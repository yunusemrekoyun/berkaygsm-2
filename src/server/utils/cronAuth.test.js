import { describe, expect, it } from "vitest";
import { authorizeCronRequest, getCronSecret } from "./cronAuth.js";

describe("authorizeCronRequest", () => {
  it("fails closed when no secret is configured", () => {
    expect(authorizeCronRequest("Bearer anything", {})).toEqual({
      ok: false,
      status: 503,
      reason: "not_configured",
    });
    expect(authorizeCronRequest("", { CRON_SECRET: "  " }).status).toBe(503);
  });

  it("accepts only the exact bearer secret", () => {
    const env = { CRON_SECRET: "s3cret" };
    expect(authorizeCronRequest("Bearer s3cret", env)).toEqual({ ok: true });
    expect(authorizeCronRequest("bearer s3cret", env)).toEqual({ ok: true });
    expect(authorizeCronRequest("Bearer s3cre", env).status).toBe(401);
    expect(authorizeCronRequest("Bearer s3cret2", env).status).toBe(401);
    expect(authorizeCronRequest(null, env).status).toBe(401);
  });

  it("falls back to MNG_CRON_SECRET", () => {
    expect(getCronSecret({ MNG_CRON_SECRET: "old" })).toBe("old");
    expect(getCronSecret({ CRON_SECRET: "new", MNG_CRON_SECRET: "old" })).toBe("new");
    expect(authorizeCronRequest("Bearer old", { MNG_CRON_SECRET: "old" })).toEqual({ ok: true });
  });
});
