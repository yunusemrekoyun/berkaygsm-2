import { describe, expect, it } from "vitest";
import {
  getClientIp,
  isLoopbackIp,
  shouldTrustProxyIpHeaders,
} from "./clientIp.js";

describe("clientIp utils", () => {
  it("ignores spoofable proxy headers when proxy trust is disabled", () => {
    expect(
      getClientIp(
        {
          "x-forwarded-for": "1.2.3.4",
          "x-real-ip": "5.6.7.8",
        },
        { trustProxyHeaders: false }
      )
    ).toBe("");
  });

  it("prefers nginx's X-Real-IP over X-Forwarded-For", () => {
    expect(
      getClientIp(
        {
          "x-forwarded-for": "6.6.6.6, 1.2.3.4",
          "x-real-ip": "1.2.3.4",
        },
        { trustProxyHeaders: true, env: {} }
      )
    ).toBe("1.2.3.4");
  });

  it("uses the right-most forwarded ip (added by our proxy), not the spoofable first one", () => {
    expect(
      getClientIp(
        {
          "x-forwarded-for": "6.6.6.6, 1.2.3.4",
        },
        { trustProxyHeaders: true, env: {} }
      )
    ).toBe("1.2.3.4");
  });

  it("only honours cf-connecting-ip / x-vercel-forwarded-for when configured", () => {
    const headers = {
      "cf-connecting-ip": "9.9.9.1",
      "x-vercel-forwarded-for": "9.9.9.2",
      "x-real-ip": "1.1.1.1",
    };
    expect(getClientIp(headers, { trustProxyHeaders: true, env: {} })).toBe("1.1.1.1");
    expect(
      getClientIp(headers, { trustProxyHeaders: true, env: { TRUST_CF_CONNECTING_IP: "true" } })
    ).toBe("9.9.9.1");
    expect(getClientIp(headers, { trustProxyHeaders: true, env: { VERCEL: "1" } })).toBe(
      "9.9.9.2"
    );
  });

  it("normalizes ipv4 ports and ipv6 mapped addresses", () => {
    expect(
      getClientIp(
        {
          "x-real-ip": "8.8.8.8:443",
        },
        { trustProxyHeaders: true, env: {} }
      )
    ).toBe("8.8.8.8");

    expect(
      getClientIp(
        {
          "x-real-ip": "::ffff:9.9.9.9",
        },
        { trustProxyHeaders: true, env: {} }
      )
    ).toBe("9.9.9.9");
  });

  it("auto trusts proxy headers on hosted environments or explicit env", () => {
    expect(shouldTrustProxyIpHeaders({ VERCEL: "1" })).toBe(true);
    expect(shouldTrustProxyIpHeaders({ TRUST_PROXY_IP_HEADERS: "true" })).toBe(
      true
    );
    expect(shouldTrustProxyIpHeaders({ TRUST_PROXY_IP_HEADERS: "false" })).toBe(
      false
    );
    expect(shouldTrustProxyIpHeaders({})).toBe(false);
  });

  it("trusts proxy headers when the direct peer or bind address is loopback", () => {
    expect(shouldTrustProxyIpHeaders({}, { directIp: "127.0.0.1" })).toBe(true);
    expect(shouldTrustProxyIpHeaders({}, { directIp: "::1" })).toBe(true);
    expect(shouldTrustProxyIpHeaders({}, { directIp: "203.0.113.5" })).toBe(false);
    expect(shouldTrustProxyIpHeaders({ HOSTNAME: "127.0.0.1" })).toBe(true);
    expect(shouldTrustProxyIpHeaders({ HOSTNAME: "0.0.0.0" })).toBe(false);
    expect(
      shouldTrustProxyIpHeaders({ HOSTNAME: "127.0.0.1", TRUST_PROXY_IP_HEADERS: "false" })
    ).toBe(false);

    expect(
      getClientIp({ "x-real-ip": "1.2.3.4" }, { env: { HOSTNAME: "127.0.0.1" } })
    ).toBe("1.2.3.4");
  });

  it("detects loopback addresses", () => {
    expect(isLoopbackIp("127.0.0.1")).toBe(true);
    expect(isLoopbackIp("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackIp("localhost")).toBe(true);
    expect(isLoopbackIp("10.0.0.1")).toBe(false);
  });
});
