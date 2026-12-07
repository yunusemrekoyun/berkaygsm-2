import Terms from "../models/Terms.js";
import PrivacyPolicy from "../models/PrivacyPolicy.js";

// KVKK consent records stored on the user. The version of the legal texts is
// the last update time of the Terms / Privacy documents the user was shown.

export const CONSENT_TYPES = Object.freeze({
  TERMS: "terms",
  PRIVACY_NOTICE: "privacy_notice",
  MARKETING: "marketing",
});

// Bump when the wording of the marketing consent checkbox changes. The
// current wording covers e-mail only; SMS needs İYS registration first.
export const MARKETING_CONSENT_VERSION = "2026-12-08";
const FALLBACK_VERSION = "unversioned";

function versionOf(doc) {
  const updatedAt = doc?.updatedAt ? new Date(doc.updatedAt) : null;
  return updatedAt && !Number.isNaN(updatedAt.getTime())
    ? updatedAt.toISOString()
    : FALLBACK_VERSION;
}

export async function resolveLegalTextVersions() {
  try {
    const [terms, privacy] = await Promise.all([
      Terms.findOne({ singleton: "terms" }).select("updatedAt").lean(),
      PrivacyPolicy.findOne({ singleton: "privacy_policy" }).select("updatedAt").lean(),
    ]);
    return { terms: versionOf(terms), privacyNotice: versionOf(privacy) };
  } catch {
    return { terms: FALLBACK_VERSION, privacyNotice: FALLBACK_VERSION };
  }
}

export function buildRegistrationConsents({
  marketingConsent = false,
  versions = {},
  ip = "",
  userAgent = "",
  now = new Date(),
} = {}) {
  const record = (type, version) => ({
    type,
    version: String(version || FALLBACK_VERSION),
    accepted: true,
    acceptedAt: now,
    ip: String(ip || ""),
    userAgent: String(userAgent || "").slice(0, 300),
  });

  const consents = [
    record(CONSENT_TYPES.TERMS, versions.terms),
    record(CONSENT_TYPES.PRIVACY_NOTICE, versions.privacyNotice),
  ];
  if (marketingConsent === true) {
    consents.push(record(CONSENT_TYPES.MARKETING, MARKETING_CONSENT_VERSION));
  }
  return consents;
}
