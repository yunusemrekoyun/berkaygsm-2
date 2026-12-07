import { describe, expect, it } from "vitest";
import {
  VISIT_DEDUPE_WINDOW_MS,
  anonymizeIp,
  buildVisitDedupeKey,
  detectBrowserFamily,
  detectDevice,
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
  it("collides inside one window and differs per path/session", () => {
    const t = 1_700_000_000_000 - (1_700_000_000_000 % VISIT_DEDUPE_WINDOW_MS);
    const key = buildVisitDedupeKey("s1", "/shop", t);
    expect(buildVisitDedupeKey("s1", "/shop", t + VISIT_DEDUPE_WINDOW_MS - 1)).toBe(key);
    expect(buildVisitDedupeKey("s1", "/shop", t + VISIT_DEDUPE_WINDOW_MS)).not.toBe(key);
    expect(buildVisitDedupeKey("s1", "/cart", t)).not.toBe(key);
    expect(buildVisitDedupeKey("s2", "/shop", t)).not.toBe(key);
  });
});

describe("VisitEvent schema", () => {
  it("has a retention TTL and no raw user agent", () => {
    const indexes = VisitEvent.schema.indexes();
    const ttl = indexes.find(([, options]) => options?.name === "visit_retention_ttl");
    expect(ttl?.[0]).toEqual({ createdAt: 1 });
    expect(ttl?.[1].expireAfterSeconds).toBe(180 * 24 * 60 * 60);
    expect(VisitEvent.schema.path("userAgent")).toBeUndefined();
    expect(indexes.map(([, options]) => options?.name).sort()).toEqual(
      VISIT_EVENT_INDEX_NAMES.filter((name) => name !== "_id_").sort()
    );
  });
});
