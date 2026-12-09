import { beforeEach, describe, expect, it, vi } from "vitest";

const reportServerError = vi.fn();
vi.mock("./errorReporter.js", () => ({ reportServerError }));

const { runHandlers, resolveBodyLimit, parseBody, splitHandlersForBody } = await import("./adapter.js");
const { AppError, GENERIC_SERVER_ERROR_MESSAGE } = await import("./errors.js");

const MB = 1024 * 1024;

function jsonRequest(body, { method = "POST", headers = {} } = {}) {
  return new Request("http://localhost/api/test", {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("adapter error boundary", () => {
  beforeEach(() => reportServerError.mockClear());

  it("returns handler output unchanged for 2xx/4xx and does not report", async () => {
    const ok = await runHandlers(jsonRequest({ a: 1 }), {
      handlers: [(req, res) => res.status(201).json({ echo: req.body.a })],
    });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toEqual({ echo: 1 });

    const bad = await runHandlers(jsonRequest({}), {
      handlers: [(req, res) => res.status(400).json({ message: "E-posta gerekli" })],
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ message: "E-posta gerekli" });
    expect(reportServerError).not.toHaveBeenCalled();
  });

  it("sanitizes controller 500 responses and reports them once", async () => {
    const response = await runHandlers(jsonRequest({ password: "secret" }), {
      route: "/payments/paynet/initialize",
      handlers: [
        (req, res) => {
          req.user = { _id: "u1" };
          return res.status(500).json({ message: "ClientSession must be from the same MongoClient" });
        },
      ],
    });
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.message).toBe(GENERIC_SERVER_ERROR_MESSAGE);
    expect(body.errorId).toMatch(/^[0-9a-f]{8}$/);
    expect(response.headers.get("x-error-id")).toBe(body.errorId);

    expect(reportServerError).toHaveBeenCalledTimes(1);
    const [, context] = reportServerError.mock.calls[0];
    expect(context).toMatchObject({
      method: "POST",
      route: "/payments/paynet/initialize",
      status: 500,
      userId: "u1",
      errorId: body.errorId,
      originalMessage: "ClientSession must be from the same MongoClient",
    });
    expect(JSON.stringify(context)).not.toContain("secret");
  });

  it("catches thrown errors: 5xx generic, 4xx intentional", async () => {
    const thrown = await runHandlers(jsonRequest({}), {
      handlers: [
        async () => {
          throw new Error("Cannot read properties of undefined");
        },
      ],
    });
    expect(thrown.status).toBe(500);
    expect((await thrown.json()).message).toBe(GENERIC_SERVER_ERROR_MESSAGE);
    expect(reportServerError).toHaveBeenCalledTimes(1);
    expect(reportServerError.mock.calls[0][0].message).toBe("Cannot read properties of undefined");

    const intentional = await runHandlers(jsonRequest({}), {
      handlers: [
        () => {
          throw new AppError(409, "Stok yetersiz", { code: "OUT_OF_STOCK" });
        },
      ],
    });
    expect(intentional.status).toBe(409);
    expect(await intentional.json()).toEqual({ message: "Stok yetersiz", code: "OUT_OF_STOCK" });
    expect(reportServerError).toHaveBeenCalledTimes(1);
  });

  it("keeps curated 503 messages", async () => {
    const response = await runHandlers(jsonRequest({}), {
      handlers: [
        (req, res) =>
          res.status(503).json({ message: "Bakım", code: "MEDIA_MIGRATION_FREEZE" }),
      ],
    });
    const body = await response.json();
    expect(body.message).toBe("Bakım");
    expect(body.code).toBe("MEDIA_MIGRATION_FREEZE");
    expect(body.errorId).toBeTruthy();
  });

  it("runs preHandlers before reading the body", async () => {
    const handler = vi.fn();
    const request = jsonRequest({ big: "x" });
    const response = await runHandlers(request, {
      preHandlers: [(req, res) => res.status(429).json({ message: "Çok fazla istek" })],
      handlers: [handler],
    });
    expect(response.status).toBe(429);
    expect(handler).not.toHaveBeenCalled();
    expect(request.bodyUsed).toBe(false);
  });
});

describe("adapter body limits", () => {
  it("derives limits from upload config", () => {
    expect(resolveBodyLimit(null)).toBe(1 * MB);
    expect(resolveBodyLimit({ type: "single", limits: { maxFileSizeMb: 5 } })).toBe(7 * MB);
    expect(
      resolveBodyLimit({ type: "array", limits: { maxFileSizeMb: 5, maxFiles: 8 } })
    ).toBe(42 * MB);
    expect(
      resolveBodyLimit({
        type: "fields",
        fields: [{ name: "a" }, { name: "b" }, { name: "c" }],
        limits: { maxFileSizeMb: 5 },
      })
    ).toBe(17 * MB);
  });

  it("rejects by Content-Length before reading the body", async () => {
    const request = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(2 * MB) },
      body: "{}",
    });
    const response = await runHandlers(request, { handlers: [vi.fn()] });
    expect(response.status).toBe(413);
    expect((await response.json()).code).toBe("PAYLOAD_TOO_LARGE");
    expect(request.bodyUsed).toBe(false);
  });

  it("caps streamed bodies without Content-Length", async () => {
    const chunk = new Uint8Array(64 * 1024);
    let sent = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (sent >= 40) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    const request = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stream,
      duplex: "half",
    });
    await expect(parseBody(request, { limit: 1 * MB })).rejects.toMatchObject({ status: 413 });
    expect(sent).toBeLessThan(40);
  });

  it("parses small json, urlencoded and multipart bodies", async () => {
    expect((await parseBody(jsonRequest({ a: 1 }))).body).toEqual({ a: 1 });

    const form = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "a=1&b=2",
    });
    expect((await parseBody(form)).body).toEqual({ a: "1", b: "2" });

    const fd = new FormData();
    fd.append("name", "x");
    fd.append("image", new Blob([new Uint8Array(10)], { type: "image/png" }), "a.png");
    const multipart = new Request("http://localhost/api/test", { method: "POST", body: fd });
    const parsed = await parseBody(multipart, { limit: 1 * MB });
    expect(parsed.body).toEqual({ name: "x" });
    expect(parsed.filesByField.image[0]).toMatchObject({ mimetype: "image/png", size: 10 });
  });

  it("enforces upload limits on routes with upload config", async () => {
    const fd = new FormData();
    fd.append("image", new Blob([new Uint8Array(10)], { type: "text/plain" }), "a.txt");
    const response = await runHandlers(
      new Request("http://localhost/api/test", { method: "POST", body: fd }),
      {
        upload: {
          type: "single",
          field: "image",
          limits: { maxFileSizeMb: 5, allowedMime: (m) => m.startsWith("image/") },
        },
        handlers: [vi.fn()],
      }
    );
    expect(response.status).toBe(415);
  });
});

describe("adapter upload routes", () => {
  const upload = { type: "single", field: "image", limits: { maxFileSizeMb: 5 } };

  function multipartRequest() {
    const fd = new FormData();
    fd.append("image", new Blob([new Uint8Array(10)], { type: "image/png" }), "a.png");
    return new Request("http://localhost/api/test", { method: "POST", body: fd });
  }

  it("runs guard middleware before reading an upload body", async () => {
    const controller = vi.fn();
    const request = multipartRequest();
    const response = await runHandlers(request, {
      upload,
      handlers: [(req, res) => res.status(401).json({ message: "Token bulunamadı" }), controller],
    });
    expect(response.status).toBe(401);
    expect(controller).not.toHaveBeenCalled();
    expect(request.bodyUsed).toBe(false);
  });

  it("rejects an oversize upload from an anonymous client with 401, not 413", async () => {
    const request = new Request("http://localhost/api/test", {
      method: "POST",
      headers: {
        "content-type": "multipart/form-data; boundary=x",
        "content-length": String(500 * MB),
      },
      body: "--x--",
    });
    const response = await runHandlers(request, {
      upload,
      handlers: [(req, res) => res.status(401).json({ message: "Token bulunamadı" }), vi.fn()],
    });
    expect(response.status).toBe(401);
  });

  it("gives the controller the parsed upload once guards pass", async () => {
    const seen = [];
    const response = await runHandlers(multipartRequest(), {
      upload,
      handlers: [
        (req, res, next) => {
          seen.push(["guard", req.file]);
          return next();
        },
        (req, res) => {
          seen.push(["controller", req.file?.originalname]);
          return res.status(200).json({ ok: true });
        },
      ],
    });
    expect(response.status).toBe(200);
    expect(seen).toEqual([
      ["guard", null],
      ["controller", "a.png"],
    ]);
  });

  it("splits only upload chains", () => {
    const a = () => {};
    const b = () => {};
    expect(splitHandlersForBody([a, b], null)).toEqual({ beforeBody: [], afterBody: [a, b] });
    expect(splitHandlersForBody([a, b], upload)).toEqual({ beforeBody: [a], afterBody: [b] });
    expect(splitHandlersForBody([b], upload)).toEqual({ beforeBody: [], afterBody: [b] });
  });

  it("every upload route authenticates before its body is read", async () => {
    const { routes } = await import("./apiRoutes.js");
    const { requireAuth } = await import("./middleware/auth.js");
    const uploadRoutes = routes.filter((entry) => entry.options?.upload);
    expect(uploadRoutes.length).toBeGreaterThan(5);
    for (const entry of uploadRoutes) {
      expect(entry.handlers[0], entry.path.join("/")).toBe(requireAuth);
      expect(entry.handlers.length, entry.path.join("/")).toBeGreaterThan(1);
    }
  });

  it("the product sets route is admin only", async () => {
    const { findRoute } = await import("./apiRoutes.js");
    const { requireAuth } = await import("./middleware/auth.js");
    const { listProductSets } = await import("./controllers/productController.js");
    const found = findRoute("GET", ["products", "some-slug", "sets"]);
    const { handlers } = found;
    expect(handlers[0]).toBe(requireAuth);
    expect(handlers).toHaveLength(3);
    expect(handlers[2]).toBe(listProductSets);
  });
});


describe("adapter cookies", () => {
  it("keeps one Set-Cookie line per cookie call, even for the same name on two paths", async () => {
    const res = await runHandlers(jsonRequest({}), {
      handlers: [
        (req, r) => {
          r.clearCookie("refreshToken", { path: "/api/auth", httpOnly: true, sameSite: "strict" });
          r.clearCookie("refreshToken", { path: "/api/auth/refresh", httpOnly: true, sameSite: "strict" });
          return r.json({ ok: true });
        },
      ],
    });
    const lines = res.headers.getSetCookie();
    expect(lines).toHaveLength(2);
    expect(lines.some((l) => l.includes("Path=/api/auth;") || l.endsWith("Path=/api/auth"))).toBe(true);
    expect(lines.some((l) => l.includes("Path=/api/auth/refresh"))).toBe(true);
    for (const line of lines) {
      expect(line).toMatch(/^refreshToken=;/);
      expect(line).toMatch(/Max-Age=0/);
      expect(line).toMatch(/HttpOnly/);
      expect(line).toMatch(/SameSite=Strict/i);
    }
  });

  it("writes a session cookie with max-age in seconds", async () => {
    const res = await runHandlers(jsonRequest({}), {
      handlers: [
        (req, r) => {
          r.cookie("refreshToken", "abc", { path: "/api/auth", httpOnly: true, secure: true, maxAge: 30 * 1000 });
          return r.json({ ok: true });
        },
      ],
    });
    const [line] = res.headers.getSetCookie();
    expect(line).toMatch(/^refreshToken=abc;/);
    expect(line).toMatch(/Max-Age=30/);
    expect(line).toMatch(/Secure/);
  });
});

describe("expected 5xx answers", () => {
  beforeEach(() => reportServerError.mockClear());

  it("does not alert or rewrite a 503 the handler marked as expected", async () => {
    const res = await runHandlers(jsonRequest({}, { method: "POST" }), {
      handlers: [
        (req, r) => {
          r.expectedServerError = true;
          return r.status(503).json({ ok: false, db: "down" });
        },
      ],
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, db: "down" });
    expect(reportServerError).not.toHaveBeenCalled();
  });

  it("still alerts an ordinary 503", async () => {
    const res = await runHandlers(jsonRequest({}), {
      handlers: [(req, r) => r.status(503).json({ message: "x" })],
    });
    expect(res.status).toBe(503);
    expect(reportServerError).toHaveBeenCalledTimes(1);
  });
});
