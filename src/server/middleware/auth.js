import jwt from "jsonwebtoken";
import User from "../models/User.js";
import { isIssuedBeforeRevocation } from "../utils/sessionRevocation.js";

async function resolveUserFromAuthHeader(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return { token: null, user: null, payload: null };

  const secret = String(process.env.JWT_ACCESS_SECRET || "").trim();
  if (!secret) {
    throw Object.assign(new Error("Kimlik doğrulama yapılandırması eksik"), {
      status: 500,
    });
  }

  const payload = jwt.verify(token, secret);

  const user = await User.findById(payload.sub).select(
    "role isDeleted deletedAlias sessionsRevokedAt"
  );

  if (!user) {
    throw Object.assign(new Error("Kullanıcı bulunamadı"), { status: 401 });
  }

  if (user.isDeleted) {
    throw Object.assign(
      new Error(
        user.deletedAlias
          ? `Hesap pasif (${user.deletedAlias})`
          : "Hesap pasif"
      ),
      { status: 403 }
    );
  }

  if (isIssuedBeforeRevocation(payload, user.sessionsRevokedAt)) {
    throw Object.assign(
      new Error("Oturumunuzun süresi doldu. Lütfen tekrar giriş yapın."),
      { status: 401 }
    );
  }

  return { token, user, payload };
}

function attachResolvedUser(req, resolved) {
  if (!resolved?.user) return;
  req.userId = resolved.user._id.toString();
  req.userRole = resolved.user.role || resolved.payload?.role;
  req.user = resolved.user;
}

export async function requireAuth(req, res, next) {
  try {
    const resolved = await resolveUserFromAuthHeader(req);
    if (!resolved?.token) {
      return res.status(401).json({ message: "Token bulunamadı" });
    }
    attachResolvedUser(req, resolved);
    return next();
  } catch (error) {
    return res
      .status(error?.status || 401)
      .json({ message: error?.message || "Geçersiz veya süresi dolmuş token" });
  }
}

// True when the Authorization header holds a token we signed for an admin,
// even if it has expired since.
function isSignedAdminToken(req) {
  try {
    const header = req.headers?.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const secret = String(process.env.JWT_ACCESS_SECRET || "").trim();
    if (!token || !secret) return false;
    const payload = jwt.verify(token, secret, { ignoreExpiration: true });
    return payload?.role === "admin";
  } catch {
    return false;
  }
}

// Lenient for public traffic: a bad token continues as anonymous. When the
// failed token was a real admin token, the failure is kept on req.authError so
// admin-only views can answer 401 (the client then refreshes the token and
// retries) instead of silently showing the public data. Any other bad token
// gets exactly what an anonymous caller gets, so it cannot be used to tell
// hidden items apart from missing ones.
export async function optionalAuth(req, res, next) {
  try {
    const resolved = await resolveUserFromAuthHeader(req);
    attachResolvedUser(req, resolved);
    return next();
  } catch (error) {
    if (!isSignedAdminToken(req)) return next();
    req.authError = {
      status: error?.status && error.status < 500 ? error.status : 401,
      message: error?.message || "Geçersiz veya süresi dolmuş token",
    };
    return next();
  }
}

/**
 * For handlers behind optionalAuth: when the caller asked for admin-only data
 * but its token failed, answer with the auth error. Returns true if handled.
 */
export function rejectFailedOptionalAuth(req, res, wantsAdminData) {
  if (!wantsAdminData || !req?.authError) return false;
  res.status(req.authError.status).json({ message: req.authError.message });
  return true;
}
