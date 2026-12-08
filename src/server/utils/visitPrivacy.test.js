import { describe, expect, it } from "vitest";
import {
  VISIT_ANALYTICS_MAX_DAYS,
  VISIT_DEDUPE_WINDOW_MS,
  VISIT_RETENTION_DAYS,
  anonymizeIp,
  buildVisitDedupeKey,
  detectBrowserFamily,
  detectDevice,
  isPrivateVisitPath,
  normalizeNavId,
  stripSecretQueryParams,
  stripSecretUrlParams,
} from "./visitPrivacy.js";
import VisitEvent, { VISIT_EVENT_INDEX_NAMES } from "../models/VisitEvent.js";

describe("anonymizeIp", () => {
  it("keeps the IPv4 /24 network", () => {
    expect(anonymizeIp("85.105.12.201")).toBe("85.105.12.0");
    expect(anonymizeIp("::ffff:85.105.12.201")).toBe("85.105.12.0");
  });

  it("keeps the IPv6 /48 network", () => {
    expect(anonymizeIp("2a02:4780:0012:abcd:1:2:3:4")).toBe("2a02:4780:12::");
    expect(anonymizeIp("2001:db8::1")).toBe("2001:db8:0::");
  });

  it("drops anything that is not an IP", () => {
    expect(anonymizeIp("")).toBe("");
    expect(anonymizeIp("unknown")).toBe("");
    expect(anonymizeIp(null)).toBe("");
  });
});

describe("user agent reduction", () => {
  const iphoneSafari =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
  const androidChrome =
    "Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";
  const windowsEdge =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0";

  it("classifies devices", () => {
    expect(detectDevice(iphoneSafari)).toBe("mobile");
    expect(detectDevice(androidChrome)).toBe("mobile");
    expect(detectDevice(windowsEdge)).toBe("desktop");
    expect(detectDevice("Mozilla/5.0 (iPad; CPU OS 17_0)")).toBe("tablet");
  });

  it("classifies browser families", () => {
    expect(detectBrowserFamily(iphoneSafari)).toBe("safari");
    expect(detectBrowserFamily(androidChrome)).toBe("chrome");
    expect(detectBrowserFamily(windowsEdge)).toBe("edge");
    expect(detectBrowserFamily("Googlebot/2.1")).toBe("bot");
    expect(detectBrowserFamily("")).toBe("other");
  });
});

describe("buildVisitDedupeKey", () => {
  it("without a navId collides inside one window and differs per path/session", () => {
    const t = 1_700_000_000_000 - (1_700_000_000_000 % VISIT_DEDUPE_WINDOW_MS);
    const key = buildVisitDedupeKey("s1", "/shop", { now: t });
    expect(buildVisitDedupeKey("s1", "/shop", { now: t + VISIT_DEDUPE_WINDOW_MS - 1 })).toBe(key);
    expect(buildVisitDedupeKey("s1", "/shop", { now: t + VISIT_DEDUPE_WINDOW_MS })).not.toBe(key);
    expect(buildVisitDedupeKey("s1", "/cart", { now: t })).not.toBe(key);
    expect(buildVisitDedupeKey("s2", "/shop", { now: t })).not.toBe(key);
  });

  it("with a navId ignores time buckets and separates navigations", () => {
    const navId = "3f1c2a9e-7b4d-4c1a-9e2f-0a1b2c3d4e5f";
    const t = 1_700_000_000_000 - (1_700_000_000_000 % VISIT_DEDUPE_WINDOW_MS);
    const key = buildVisitDedupeKey("s1", "/shop", { navId, now: t - 1 });
    expect(buildVisitDedupeKey("s1", "/shop", { navId, now: t + 1 })).toBe(key);
    expect(
      buildVisitDedupeKey("s1", "/shop", { navId: "aaaaaaaa-other-nav", now: t - 1 })
    ).not.toBe(key);
  });

  it("ignores malformed navIds", () => {
    expect(normalizeNavId("short")).toBe("");
    expect(normalizeNavId("a b c d e f g h")).toBe("");
    expect(normalizeNavId("x".repeat(65))).toBe("");
    const t = 1_700_000_000_000;
    expect(buildVisitDedupeKey("s1", "/shop", { navId: "bad id!", now: t })).toBe(
      buildVisitDedupeKey("s1", "/shop", { now: t })
    );
  });
});

describe("visit retention", () => {
  it("keeps enough history to compare the longest analytics range with the one before", () => {
    expect(VISIT_RETENTION_DAYS).toBeGreaterThanOrEqual(2 * VISIT_ANALYTICS_MAX_DAYS);
  });
});

describe("VisitEvent schema", () => {
  it("has a retention TTL and no raw user agent", () => {
    const indexes = VisitEvent.schema.indexes();
    const ttl = indexes.find(([, options]) => options?.name === "visit_retention_ttl");
    expect(ttl?.[0]).toEqual({ createdAt: 1 });
    expect(ttl?.[1].expireAfterSeconds).toBe(VISIT_RETENTION_DAYS * 24 * 60 * 60);
    expect(VisitEvent.schema.path("userAgent")).toBeUndefined();
    expect(indexes.map(([, options]) => options?.name).sort()).toEqual(
      VISIT_EVENT_INDEX_NAMES.filter((name) => name !== "_id_").sort()
    );
  });
});

describe("secret URL parts", () => {
  it("never stores the password reset page", () => {
    expect(isPrivateVisitPath("/reset-password")).toBe(true);
    expect(isPrivateVisitPath("/reset-password/x")).toBe(true);
    expect(isPrivateVisitPath("/reset-passwords-faq")).toBe(false);
    expect(isPrivateVisitPath("/shop")).toBe(false);
  });

  it("removes a reset token from the query and the referrer", () => {
    expect(stripSecretQueryParams("token=XYZ&utm_source=mail")).toBe("utm_source=mail");
    expect(stripSecretQueryParams("?token=XYZ")).toBe("");
    expect(stripSecretQueryParams("q=kılıf")).toBe("q=kılıf");
    expect(stripSecretUrlParams("https://www.ceplife.com/reset-password?token=XYZ#a")).toBe(
      "https://www.ceplife.com/reset-password#a"
    );
    expect(stripSecretUrlParams("https://www.google.com/")).toBe("https://www.google.com/");
  });
});
