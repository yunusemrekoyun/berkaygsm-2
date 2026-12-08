import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import UserDetails from "../models/UserDetails.js";
import { shapeUser } from "../utils/userPresenter.js";
import { issueAutoCouponsForNewUser } from "../utils/couponEngine.js";
import { validatePasswordPolicy } from "../../utils/passwordPolicy.js";
import { isOptionalTrPhoneValid } from "../../utils/phone.js";
import {
  buildRefreshSessionRecord,
  findRefreshSession,
  generateRefreshSessionId,
  pruneRefreshSessions,
  removeRefreshSession,
  upsertRefreshSession,
} from "../utils/refreshSessions.js";
import {
  isTurnstileConfigured,
  verifyTurnstileToken,
} from "../utils/turnstile.js";
import {
  isValidAccountEmail,
  normalizeAccountEmail,
} from "../utils/accountEmail.js";
import {
  isIssuedBeforeRevocation,
  revokeAllSessions,
} from "../utils/sessionRevocation.js";
import { runInMongoTransaction } from "../db/transaction.js";
import {
  ACCOUNT_PASSWORD_BLOCK_MESSAGE,
  accountPasswordGuard,
  passwordResetEmailLimiter,
} from "../rateLimiters.js";
import {
  PASSWORD_RESET_TTL_MS,
  consumePasswordResetToken,
  createPasswordResetToken,
  findActivePasswordResetToken,
  invalidatePasswordResetTokens,
  releasePasswordResetToken,
} from "../services/passwordResetService.js";
import {
  buildPasswordResetUrl,
  sendPasswordChangedEmail,
  sendPasswordResetEmail,
} from "../services/mail/passwordReset.js";
import {
  buildRegistrationConsents,
  resolveLegalTextVersions,
} from "../services/consentService.js";
import { logger } from "../utils/logger.js";

const ACCESS_EXPIRES = process.env.JWT_ACCESS_EXPIRES || "15m";
const REFRESH_EXPIRES = process.env.JWT_REFRESH_EXPIRES || "7d";

const resolveSameSite = (value = "strict") => {
  const normalized = String(value).trim().toLowerCase();
  if (["strict", "lax", "none"].includes(normalized)) return normalized;
  return "strict";
};

const secureCookieDefault =
  process.env.COOKIE_SECURE === "false"
    ? false
    : process.env.COOKIE_SECURE === "true"
    ? true
    : process.env.NODE_ENV !== "development";

const sameSiteDefault = resolveSameSite(process.env.COOKIE_SAMESITE || "strict");

function getCookieDomain() {
  const explicit = String(process.env.COOKIE_DOMAIN || "").trim();
  if (explicit) return explicit;

  const candidates = [
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.PAYNET_CALLBACK_BASE_URL,
    process.env.MAIL_PUBLIC_BASE_URL,
  ];

  for (const candidate of candidates) {
    const raw = String(candidate || "").trim();
    if (!raw) continue;
    try {
      const host = new URL(raw).hostname.toLowerCase();
      if (host === "ceplife.com" || host === "www.ceplife.com") {
        return ".ceplife.com";
      }
    } catch {
      // ignore invalid URL candidates
    }
  }

  return undefined;
}

function getAccessTokenSecret() {
  const secret = String(process.env.JWT_ACCESS_SECRET || "").trim();
  if (!secret) {
    throw new Error("JWT_ACCESS_SECRET yapılandırılmamış");
  }
  return secret;
}

function getRefreshTokenSecret() {
  const secret = String(process.env.JWT_REFRESH_SECRET || "").trim();
  if (!secret) {
    throw new Error("JWT_REFRESH_SECRET yapılandırılmamış");
  }
  return secret;
}

function getRefreshCookieSameSite() {
  // External payment providers redirect users back to the site after payment.
  // Strict cookies are not reliable for that return leg, so auth refresh must
  // stay at least Lax even if the broader site policy is configured as Strict.
  if (sameSiteDefault === "strict") return "lax";
  return sameSiteDefault;
}

function parseBooleanLike(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "boolean") return value;
  const normalized = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function signAccessToken(payload) {
  return jwt.sign(payload, getAccessTokenSecret(), { expiresIn: ACCESS_EXPIRES });
}

function signRefreshToken(payload) {
  return jwt.sign(payload, getRefreshTokenSecret(), { expiresIn: REFRESH_EXPIRES });
}

function clearRefreshCookie(res) {
  const common = {
    sameSite: getRefreshCookieSameSite(),
    secure: secureCookieDefault,
    httpOnly: true,
    ...(getCookieDomain() ? { domain: getCookieDomain() } : {}),
  };
  res.clearCookie("refreshToken", {
    ...common,
    path: "/api/auth",
  });
  res.clearCookie("refreshToken", {
    ...common,
    path: "/api/auth/refresh",
  });
}

function setRefreshCookie(res, token) {
  clearRefreshCookie(res);
  res.cookie("refreshToken", token, {
    httpOnly: true,
    secure: secureCookieDefault,
    sameSite: getRefreshCookieSameSite(),
    ...(getCookieDomain() ? { domain: getCookieDomain() } : {}),
    path: "/api/auth",
    maxAge: 1000 * 60 * 60 * 24 * 30,
  });
}

function decodeRefreshExpiry(token) {
  const decoded = jwt.decode(token);
  const expSeconds = Number(decoded?.exp || 0);
  if (!Number.isFinite(expSeconds) || expSeconds <= 0) return null;
  return new Date(expSeconds * 1000);
}

function attachRefreshSession(user, { sid, token, now = new Date() }) {
  const sessions = pruneRefreshSessions(user.refreshSessions || [], {
    now,
  });
  user.refreshSessions = upsertRefreshSession(
    sessions,
    buildRefreshSessionRecord({
      sid,
      token,
      expiresAt: decodeRefreshExpiry(token),
      createdAt: now,
      lastUsedAt: now,
    }),
    { now }
  );
  user.refreshToken = null;
}

function buildRefreshTokenPayload(user, sid) {
  return {
    sub: user._id,
    role: user.role,
    sid,
  };
}

async function issueSessionTokens(user) {
  const sid = generateRefreshSessionId();
  const accessToken = signAccessToken({ sub: user._id, role: user.role });
  const refreshToken = signRefreshToken(buildRefreshTokenPayload(user, sid));
  attachRefreshSession(user, { sid, token: refreshToken });
  await user.save();
  return { accessToken, refreshToken };
}

async function ensureAuthTurnstile(req, res, token) {
  if (!isTurnstileConfigured()) return true;

  if (!String(token || "").trim()) {
    res.status(400).json({ message: "Lütfen doğrulama adımını tamamlayın." });
    return false;
  }

  const turnstileResult = await verifyTurnstileToken({
    token,
    remoteIp: req.ip,
    expectedHostname: process.env.TURNSTILE_EXPECTED_HOSTNAME || "",
  });

  if (!turnstileResult?.success) {
    res.status(400).json({
      message: "Doğrulama başarısız. Lütfen tekrar deneyin.",
      details: turnstileResult?.["error-codes"] || [],
    });
    return false;
  }

  return true;
}

export const REGISTRATION_CONSENT_REQUIRED_MESSAGE =
  "Kayıt için Kullanım Koşulları’nı kabul etmeniz ve Aydınlatma Metni’ni okuduğunuzu onaylamanız gerekiyor.";
const INVALID_LOGIN_MESSAGE = "E-posta veya şifre hatalı";

// Compared against when the e-mail is unknown, so a miss costs as much time as
// a wrong password and response timing does not reveal registered addresses.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync("ceplife-timing-guard", 10);

function getUserAgent(req) {
  return String(req.headers?.["user-agent"] || "");
}

/** POST /api/auth/register */
export const register = async (req, res) => {
  const {
    firstName,
    lastName,
    email,
    phone,
    password,
    maintenanceAnnouncementsEnabled,
    termsAccepted,
    privacyNoticeAcknowledged,
    marketingConsent,
    turnstileToken,
  } = req.body || {};
  if (!firstName || !lastName || !email || !password)
    return res.status(400).json({ message: "Zorunlu alanlar eksik" });
  if (
    typeof firstName !== "string" ||
    typeof lastName !== "string" ||
    typeof password !== "string" ||
    (phone != null && typeof phone !== "string")
  ) {
    return res.status(400).json({ message: "Geçersiz istek içeriği" });
  }
  if (!isOptionalTrPhoneValid(phone)) {
    return res.status(400).json({ message: "Geçerli bir telefon numarası girin." });
  }

  if (
    !parseBooleanLike(termsAccepted, false) ||
    !parseBooleanLike(privacyNoticeAcknowledged, false)
  ) {
    return res.status(400).json({
      message: REGISTRATION_CONSENT_REQUIRED_MESSAGE,
      code: "CONSENT_REQUIRED",
    });
  }

  const normalizedEmail = normalizeAccountEmail(email);
  if (!isValidAccountEmail(normalizedEmail)) {
    return res.status(400).json({ message: "Geçerli bir e-posta adresi girin." });
  }

  if (!(await ensureAuthTurnstile(req, res, turnstileToken))) return;

  const passwordCheck = validatePasswordPolicy(password);
  if (!passwordCheck.ok) {
    return res.status(400).json({ message: passwordCheck.message });
  }

  const exists = await User.findOne({ email: normalizedEmail });
  if (exists) return res.status(409).json({ message: "E-posta zaten kullanılıyor" });

  const passwordHash = await bcrypt.hash(password, 10);
  const consents = buildRegistrationConsents({
    marketingConsent: parseBooleanLike(marketingConsent, false),
    versions: await resolveLegalTextVersions(),
    ip: req.ip,
    userAgent: getUserAgent(req),
  });
  const user = await User.create({
    firstName: firstName.trim(),
    lastName: lastName.trim(),
    email: normalizedEmail,
    phone: typeof phone === "string" ? phone.trim() : phone,
    maintenanceAnnouncementsEnabled:
      maintenanceAnnouncementsEnabled !== undefined
        ? parseBooleanLike(maintenanceAnnouncementsEnabled, true)
        : true,
    passwordHash,
    role: "user",
    consents,
  });
  await UserDetails.create({ user: user._id });

  const { accessToken, refreshToken } = await issueSessionTokens(user);

  try {
    await issueAutoCouponsForNewUser(user._id?.toString?.() || user._id);
  } catch (error) {
    console.error("Auto coupon assignment failed on register", {
      userId: user._id?.toString?.() || null,
      error: error?.message || String(error),
    });
  }

  setRefreshCookie(res, refreshToken);
  res
    .status(201)
    .json({ user: shapeUser(user), accessToken, expiresIn: ACCESS_EXPIRES });
};

/** POST /api/auth/login */
export const login = async (req, res) => {
  const { email, password, turnstileToken } = req.body || {};
  if (!email || !password)
    return res.status(400).json({ message: "Giriş bilgileri eksik" });

  if (!(await ensureAuthTurnstile(req, res, turnstileToken))) return;

  const normalizedEmail = normalizeAccountEmail(email);
  const passwordAttempt = await accountPasswordGuard.begin(normalizedEmail, req.ip);
  if (passwordAttempt.blocked) {
    return res
      .status(429)
      .json({ message: ACCOUNT_PASSWORD_BLOCK_MESSAGE, code: "LOGIN_TEMPORARILY_BLOCKED" });
  }

  const user = normalizedEmail ? await User.findOne({ email: normalizedEmail }) : null;
  const ok = await bcrypt.compare(
    String(password),
    user?.passwordHash || DUMMY_PASSWORD_HASH
  );

  if (!user || !ok) {
    await accountPasswordGuard.hit(normalizedEmail, req.ip, passwordAttempt);
    return res.status(401).json({ message: INVALID_LOGIN_MESSAGE });
  }

  // 🚫 Silinmiş hesap login yapamaz
  if (user.isDeleted) {
    return res.status(403).json({
      message: user.deletedAlias
        ? `Hesap pasif (${user.deletedAlias})`
        : "Hesap pasif",
    });
  }

  await accountPasswordGuard.reset(normalizedEmail, req.ip);
  const { accessToken, refreshToken } = await issueSessionTokens(user);

  setRefreshCookie(res, refreshToken);
  res.json({ user: shapeUser(user), accessToken, expiresIn: ACCESS_EXPIRES });
};

/** POST /api/auth/refresh */
export const refresh = async (req, res) => {
  const token = req.cookies?.refreshToken;
  // A visitor who never logged in has no cookie. That is not an error, so
  // answer 200 without a token instead of a 401 the browser logs as a failure.
  if (!token) return res.json({ accessToken: null });

  try {
    const payload = jwt.verify(token, getRefreshTokenSecret());
    const user = await User.findById(payload.sub);

    if (!user)
      return res.status(401).json({ message: "Geçersiz refresh token" });

    // A password reset/change logged this session out.
    if (isIssuedBeforeRevocation(payload, user.sessionsRevokedAt)) {
      return res.status(401).json({ message: "Geçersiz refresh token" });
    }

    const now = new Date();
    const sessions = pruneRefreshSessions(user.refreshSessions || [], { now });
    const matchedSession = findRefreshSession(sessions, {
      sid: payload?.sid,
      token,
      now,
    });
    const legacyMatch = user.refreshToken === token;

    if (!matchedSession && !legacyMatch)
      return res.status(401).json({ message: "Geçersiz refresh token" });

    // 🚫 Silinmiş hesap token yenileyemez
    if (user.isDeleted) {
      return res.status(403).json({ message: "Hesap pasif" });
    }

    const sid =
      matchedSession?.sid ||
      (typeof payload?.sid === "string" && payload.sid.trim()) ||
      generateRefreshSessionId();
    const newAccess = signAccessToken({ sub: user._id, role: user.role });
    const newRefresh = signRefreshToken(buildRefreshTokenPayload(user, sid));

    const nextSessions = upsertRefreshSession(
      sessions,
      buildRefreshSessionRecord({
        sid,
        token: newRefresh,
        expiresAt: decodeRefreshExpiry(newRefresh),
        createdAt: matchedSession?.createdAt || now,
        lastUsedAt: now,
      }),
      { now }
    );
    // Conditional write: if a password reset/change revoked every session
    // after we read the user, do not put the old session list back.
    const written = await User.updateOne(
      { _id: user._id, sessionsRevokedAt: user.sessionsRevokedAt ?? null },
      { $set: { refreshSessions: nextSessions, refreshToken: null } }
    );
    if (!written?.matchedCount) {
      return res.status(401).json({ message: "Geçersiz refresh token" });
    }

    setRefreshCookie(res, newRefresh);
    res.json({ accessToken: newAccess, expiresIn: ACCESS_EXPIRES });
  } catch (e) {
    return res.status(401).json({ message: "Token yenileme başarısız" });
  }
};

/** POST /api/auth/logout */
export const logout = async (req, res) => {
  const token = req.cookies?.refreshToken;
  if (token) {
    try {
      const payload = jwt.verify(token, getRefreshTokenSecret());
      const user = await User.findById(payload.sub);
      if (user) {
        user.refreshSessions = removeRefreshSession(user.refreshSessions || [], {
          sid: payload?.sid,
          token,
        });
        if (user.refreshToken === token) {
          user.refreshToken = null;
        }
        await user.save();
      }
    } catch {
      // ignore invalid token
    }
  }
  clearRefreshCookie(res);
  res.json({ ok: true });
};

/** GET /api/auth/me (Access Token gerekli) */
export const me = async (req, res) => {
  const user = await User.findById(req.userId);
  if (!user) return res.status(404).json({ message: "Kullanıcı bulunamadı" });

  // 🚫 Soft-deleted kullanıcıya 403 dön
  if (user.isDeleted) {
    return res.status(403).json({
      message: user.deletedAlias
        ? `Hesap pasif (${user.deletedAlias})`
        : "Hesap pasif",
    });
  }

  res.json({ user: shapeUser(user) });
};

// ─── Password reset / change ─────────────────────────────────────────────────

export const FORGOT_PASSWORD_NEUTRAL_MESSAGE =
  "Bu e-posta adresiyle kayıtlı bir hesap varsa, şifre sıfırlama bağlantısını birkaç dakika içinde göndereceğiz. Gelen kutunuzu ve gereksiz klasörünü kontrol edin.";
export const RESET_LINK_INVALID_MESSAGE =
  "Şifre sıfırlama bağlantısı geçersiz veya süresi dolmuş. Lütfen yeni bir bağlantı isteyin.";
const WRONG_CURRENT_PASSWORD_MESSAGE = "Mevcut şifreniz hatalı.";
const PASSWORD_RESET_TOO_MANY_MESSAGE =
  "Kısa sürede çok fazla şifre sıfırlama isteği yapıldı. Lütfen biraz sonra tekrar deneyin.";

function sendSecurityMailInBackground(task, context) {
  // Not awaited: the response must not wait for SMTP, and its timing must not
  // depend on whether a mail was sent.
  Promise.resolve()
    .then(task)
    .then((result) => {
      if (result && result.ok === false && !result.skipped) {
        logger.warn({ context, error: result.error }, "Security e-mail not sent");
      }
    })
    .catch((error) => {
      logger.error({ context, err: error?.message || String(error) }, "Security e-mail failed");
    });
}

function invalidResetLink(res) {
  return res
    .status(400)
    .json({ message: RESET_LINK_INVALID_MESSAGE, code: "RESET_TOKEN_INVALID" });
}

/** POST /api/auth/forgot-password */
export const forgotPassword = async (req, res) => {
  const { email, turnstileToken } = req.body || {};
  const normalizedEmail = normalizeAccountEmail(email);
  if (!isValidAccountEmail(normalizedEmail)) {
    return res.status(400).json({ message: "Geçerli bir e-posta adresi girin." });
  }

  if (!(await ensureAuthTurnstile(req, res, turnstileToken))) return;

  // Over the per-address limit nothing is sent, but the answer stays the same.
  // The account lookup and token creation run in the background too, so the
  // response time does not depend on whether the address is registered.
  const { blocked } = await passwordResetEmailLimiter.hit(normalizedEmail);
  if (!blocked) {
    const ip = req.ip;
    sendSecurityMailInBackground(async () => {
      const user = await User.findOne({ email: normalizedEmail });
      if (!user || user.isDeleted) return null;
      const token = await createPasswordResetToken(user, { ip });
      return sendPasswordResetEmail({
        user,
        resetUrl: buildPasswordResetUrl(token),
        validMinutes: Math.round(PASSWORD_RESET_TTL_MS / 60000),
      });
    }, "password-reset");
  }

  res.json({ ok: true, message: FORGOT_PASSWORD_NEUTRAL_MESSAGE });
};

/** POST /api/auth/reset-password */
export const resetPassword = async (req, res) => {
  const { token, password } = req.body || {};
  if (!token || !password) {
    return res
      .status(400)
      .json({ message: "Yeni şifreniz ve geçerli bir sıfırlama bağlantısı gerekli." });
  }

  const passwordCheck = validatePasswordPolicy(password);
  if (!passwordCheck.ok) {
    return res.status(400).json({ message: passwordCheck.message });
  }

  const record = await findActivePasswordResetToken(String(token));
  if (!record) return invalidResetLink(res);

  const user = await User.findById(record.user);
  if (!user || user.isDeleted) return invalidResetLink(res);

  const emailKey = normalizeAccountEmail(user.email);
  const { blocked } = await passwordResetEmailLimiter.hit(`reset:${emailKey}`);
  if (blocked) {
    return res.status(429).json({ message: PASSWORD_RESET_TOO_MANY_MESSAGE });
  }

  const newHash = await bcrypt.hash(String(password), 10);

  // Consuming the link and saving the password succeed or fail together, so
  // a failed save never burns the link.
  const consumed = await runInMongoTransaction(async (session, { atomic }) => {
    const used = await consumePasswordResetToken(record._id, { session });
    if (!used) return false;
    user.passwordHash = newHash;
    revokeAllSessions(user);
    try {
      await user.save(session ? { session } : undefined);
    } catch (error) {
      if (!atomic) {
        await releasePasswordResetToken(record._id).catch(() => {});
      }
      throw error;
    }
    await invalidatePasswordResetTokens(user._id, { session });
    return true;
  });
  if (!consumed) return invalidResetLink(res);

  await accountPasswordGuard.reset(emailKey, req.ip);

  sendSecurityMailInBackground(() => sendPasswordChangedEmail({ user }), "password-reset-done");

  clearRefreshCookie(res);
  res.json({
    ok: true,
    message:
      "Şifreniz güncellendi. Güvenliğiniz için tüm cihazlardaki oturumlar kapatıldı; yeni şifrenizle giriş yapabilirsiniz.",
  });
};

/** POST /api/auth/change-password (Access Token gerekli) */
export const changePassword = async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword) {
    return res.status(400).json({ message: "Mevcut ve yeni şifrenizi girin." });
  }

  const user = await User.findById(req.userId);
  if (!user) return res.status(404).json({ message: "Kullanıcı bulunamadı" });
  if (user.isDeleted) return res.status(403).json({ message: "Hesap pasif" });

  const emailKey = normalizeAccountEmail(user.email);
  const passwordAttempt = await accountPasswordGuard.begin(emailKey, req.ip);
  if (passwordAttempt.blocked) {
    return res.status(429).json({ message: ACCOUNT_PASSWORD_BLOCK_MESSAGE });
  }

  // A wrong current password is a 400 (not 401) so the client keeps the session.
  const ok = await bcrypt.compare(String(currentPassword), user.passwordHash);
  if (!ok) {
    await accountPasswordGuard.hit(emailKey, req.ip, passwordAttempt);
    return res
      .status(400)
      .json({ message: WRONG_CURRENT_PASSWORD_MESSAGE, code: "WRONG_PASSWORD" });
  }

  const passwordCheck = validatePasswordPolicy(newPassword);
  if (!passwordCheck.ok) {
    return res.status(400).json({ message: passwordCheck.message });
  }
  if (String(newPassword) === String(currentPassword)) {
    return res
      .status(400)
      .json({ message: "Yeni şifreniz mevcut şifrenizden farklı olmalı." });
  }

  user.passwordHash = await bcrypt.hash(String(newPassword), 10);
  // Every other device is logged out; this one gets a fresh session.
  revokeAllSessions(user);
  const { accessToken, refreshToken } = await issueSessionTokens(user);
  await invalidatePasswordResetTokens(user._id);
  await accountPasswordGuard.reset(emailKey, req.ip);

  sendSecurityMailInBackground(() => sendPasswordChangedEmail({ user }), "password-change");

  setRefreshCookie(res, refreshToken);
  res.json({
    ok: true,
    message: "Şifreniz güncellendi. Diğer cihazlardaki oturumlarınız kapatıldı.",
    accessToken,
    expiresIn: ACCESS_EXPIRES,
  });
};
