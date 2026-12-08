// Route-level checks: run the real middleware chain from apiRoutes (the
// validateBody step in particular) and assert the handler gets every field
// it reads. Controller unit tests call handlers directly and cannot catch a
// schema that strips or rewrites a field.
import { describe, expect, it } from "vitest";
import { findRoute, routes } from "./apiRoutes.js";
import { optionalAuth, requireAuth } from "./middleware/auth.js";
import { sanitizeCheckoutItemsInput } from "./services/order/orderCartInput.js";

const OWNER = "64b7f0c2a1b2c3d4e5f60718";
const ADDRESS = "64b7f0c2a1b2c3d4e5f60719";

function routeKey(entry) {
  return `${entry.method} /${entry.path.join("/")}`;
}

/**
 * Runs the body-shaping middlewares of a route (the validateBody steps) and
 * returns what the final handler would receive. Auth, role and rate-limit
 * middlewares do not touch the body and need a database, so they are skipped.
 */
function runRoute(method, path, { body = {}, query = {} } = {}) {
  const match = findRoute(method, path.split("/").filter(Boolean));
  if (!match) throw new Error(`No route for ${method} ${path}`);
  const req = { method, body: structuredClone(body), query: { ...query }, params: match.params };
  const res = {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
  for (const middleware of match.handlers.slice(0, -1)) {
    if (!middleware.schema) continue;
    let passed = false;
    middleware(req, res, () => {
      passed = true;
    });
    if (!passed) return { reached: false, status: res.statusCode, error: res.payload, match };
  }
  return { reached: true, body: req.body, query: req.query, params: req.params, match };
}

// A realistic body for every route that validates its body, using the keys
// its handler reads. `expected` is what the handler must receive (defaults to
// the body itself, i.e. nothing dropped or rewritten).
const FULL_BODIES = {
  "POST /payments/paynet/initialize": {
    body: {
      addressId: ADDRESS,
      addressSnapshot: {
        fullName: "Ali Veli",
        phone: "05551112233",
        country: "TR",
        city: "Kütahya",
        district: "Merkez",
        postalCode: "43000",
        addressLine: "Cumhuriyet Cd. 1",
      },
      items: [
        { kind: "product", id: "p1", qty: 2, variant: { color: "Siyah", size: "M", attribute: "128GB" } },
        {
          kind: "set",
          id: "s1",
          qty: 1,
          selections: [{ productId: "p2", color: "Mavi", size: "L", attribute: "64GB", qtyInSet: 2 }],
        },
      ],
      couponCode: "HOSGELDIN",
      note: "Kapıya bırakın",
      legalConsent: { distanceSales: true, preInformation: true },
      expectedTotal: "1299.90",
      identityNumber: "10000000146",
      guestCustomer: { fullName: "Ali Veli", email: "ali@example.com", phone: "05551112233" },
    },
  },
  "PATCH /orders/admin/:id/status": {
    body: {
      status: "shipped",
      fromStatus: "paid",
      paymentMethod: "cash",
      paymentTxnId: "TX-1",
      markPaid: true,
      shipmentMode: "manual",
    },
  },
  "POST /stocks": {
    body: {
      ownerModel: "Product",
      owner: OWNER,
      color: "Siyah",
      size: "M",
      attributeValue: "128GB",
      qtyOnHand: 5,
      sku: "SKU-1",
      isActive: true,
      note: "raf 3",
      mode: "set",
    },
  },
  "PATCH /stocks/:id": {
    body: { qtyOnHand: 5, sku: "SKU-1", isActive: false, note: "raf 3" },
  },
  "PUT /stocks/sync": {
    body: {
      ownerModel: "Product",
      owner: OWNER,
      rows: [
        {
          color: "Siyah",
          size: "M",
          attributeValue: "128GB",
          qtyOnHand: 10,
          originalQtyOnHand: 8,
          sku: "SKU-1",
          isActive: true,
          note: "raf 3",
        },
      ],
    },
  },
  "POST /print-jobs/claim": {
    body: { agentId: "agent-1", printerName: "Kasa" },
  },
  "POST /print-jobs/:id/complete": {
    body: { printerName: "Kasa" },
  },
  "POST /print-jobs/:id/fail": {
    body: { printerName: "Kasa", error: "Kağıt bitti", retryable: true },
  },
  "PUT /color-names": {
    body: { value: "#4D1821", labels: { tr: "Bordo", en: "Burgundy" } },
  },
  "PUT /print/customer-receipt-config": {
    body: {
      slogan: "Teşekkürler",
      message: "Yine bekleriz",
      instagramUrl: "https://instagram.com/x",
      tiktokUrl: "https://tiktok.com/@x",
    },
  },
};

function samplePath(entry) {
  return `/${entry.path.map((token) => (token.startsWith(":") ? "id1" : token)).join("/")}`;
}

describe("every validated route keeps the fields its handler reads", () => {
  const validated = routes.filter((entry) => entry.handlers.some((handler) => handler.schema));

  it("has a full sample body for each route that validates its body", () => {
    const missing = validated.map(routeKey).filter((key) => !FULL_BODIES[key]);
    expect(missing).toEqual([]);
  });

  for (const entry of validated) {
    const key = routeKey(entry);
    it(`${key} passes a full body through unchanged`, () => {
      const sample = FULL_BODIES[key];
      if (!sample) return;
      const result = runRoute(entry.method, samplePath(entry), { body: sample.body });
      expect(result.error).toBeUndefined();
      expect(result.reached).toBe(true);
      expect(result.body).toMatchObject(sample.expected || sample.body);
    });
  }
});

describe("POST /payments/paynet/initialize", () => {
  const base = FULL_BODIES["POST /payments/paynet/initialize"].body;

  it("gives the service the same cart whether aliases or canonical keys are sent", () => {
    const aliasItems = [
      { id: "p1", quantity: 5 },
      { productId: "p2", count: 3, colour: "Red", size: "M", attributeValue: "256GB" },
      { id: "p3", amount: 2, variant: { selectedColor: "Blue", attributeValue: "128GB" } },
      {
        kind: "set",
        id: "s1",
        q: 2,
        items: [
          { id: "x1", quantity: 3, colour: "Black", attributeValue: "64GB" },
          { product: { _id: "x2" }, qty: 2 },
        ],
      },
    ];
    const result = runRoute("POST", "/payments/paynet/initialize", {
      body: { ...base, items: aliasItems },
    });
    expect(result.reached).toBe(true);
    const fromRoute = sanitizeCheckoutItemsInput(result.body.items);
    expect(fromRoute).toEqual(sanitizeCheckoutItemsInput(aliasItems));
    expect(fromRoute.map((item) => item.qty)).toEqual([5, 3, 2, 2]);
    expect(fromRoute[3].selections.map((sel) => sel.qtyInSet)).toEqual([3, 2]);
  });

  it("keeps expectedTotal and passes identity checks on to the controller", () => {
    const result = runRoute("POST", "/payments/paynet/initialize", {
      body: { ...base, expectedTotal: 99.9, identityNumber: "100 000 001 46" },
    });
    expect(result.body.expectedTotal).toBe(99.9);
    expect(result.body.identityNumber).toBe("100 000 001 46");
  });

  it("accepts addressId null for a guest checkout", () => {
    const result = runRoute("POST", "/payments/paynet/initialize", {
      body: { ...base, addressId: null },
    });
    expect(result.reached).toBe(true);
    expect(result.body.addressId).toBeNull();
  });
});

describe("PUT /stocks/sync", () => {
  it("passes originalQtyOnHand to the handler and keeps empty values absent", () => {
    const result = runRoute("PUT", "/stocks/sync", {
      body: {
        ownerModel: "Product",
        owner: OWNER,
        rows: [
          { color: "A", qtyOnHand: 10, originalQtyOnHand: 8 },
          { color: "B", qtyOnHand: 10, originalQtyOnHand: null },
          { color: "C", qtyOnHand: 10, originalQtyOnHand: "" },
        ],
      },
    });
    expect(result.body.rows.map((row) => row.originalQtyOnHand)).toEqual([8, undefined, undefined]);
  });
});

describe("PATCH /stocks/:id", () => {
  it("leaves sku and note out when the client does not send them", () => {
    const result = runRoute("PATCH", "/stocks/abc", { body: { qtyOnHand: 5 } });
    expect(result.body).toEqual({ qtyOnHand: 5 });
  });

  it("rejects an empty body", () => {
    const result = runRoute("PATCH", "/stocks/abc", { body: {} });
    expect(result.reached).toBe(false);
    expect(result.status).toBe(400);
  });
});

describe("PUT /color-names", () => {
  it("normalises the code and accepts a missing English name", () => {
    const result = runRoute("PUT", "/color-names", {
      body: { value: " 4d1821 ", labels: { tr: " Bordo " } },
    });
    expect(result.reached).toBe(true);
    expect(result.body).toEqual({ value: "#4D1821", labels: { tr: "Bordo", en: "" } });
  });

  it("expands a 3-digit code", () => {
    const result = runRoute("PUT", "/color-names", {
      body: { value: "#abc", labels: { tr: "Açık Mavi" } },
    });
    expect(result.body.value).toBe("#AABBCC");
  });

  it("requires a Turkish name", () => {
    for (const labels of [{}, { tr: "" }, { tr: "   " }, { en: "Burgundy" }]) {
      const result = runRoute("PUT", "/color-names", { body: { value: "#4D1821", labels } });
      expect(result.reached).toBe(false);
      expect(result.status).toBe(400);
    }
  });

  it("rejects a name that is itself a colour code", () => {
    for (const tr of ["#FFFFFF", "4D1821", "rgb(1, 2, 3)"]) {
      const result = runRoute("PUT", "/color-names", {
        body: { value: "#4D1821", labels: { tr } },
      });
      expect(result.reached).toBe(false);
    }
    const english = runRoute("PUT", "/color-names", {
      body: { value: "#4D1821", labels: { tr: "Bordo", en: "#4D1821" } },
    });
    expect(english.reached).toBe(false);
  });

  it("rejects something that is not a colour code", () => {
    for (const value of ["", "kırmızı", "#12", "#GGGGGG", "rgb(1,2,3)"]) {
      const result = runRoute("PUT", "/color-names", { body: { value, labels: { tr: "Bordo" } } });
      expect(result.reached).toBe(false);
      expect(result.status).toBe(400);
    }
  });

  it("drops unknown keys", () => {
    const result = runRoute("PUT", "/color-names", {
      body: { value: "#4D1821", labels: { tr: "Bordo", de: "Weinrot" }, _id: "x" },
    });
    expect(result.body).toEqual({ value: "#4D1821", labels: { tr: "Bordo", en: "" } });
  });

  it("reading and deleting names need no body schema; writes are admin only", () => {
    const get = findRoute("GET", ["color-names"]);
    expect(get).toBeTruthy();
    expect(get.handlers).not.toContain(requireAuth);
    const del = findRoute("DELETE", ["color-names", "4D1821"]);
    expect(del.params).toEqual({ value: "4D1821" });

    // Runs the guards (everything before the controller except auth and body
    // validation) for a user with the given role; true when all let it pass.
    const guardsPass = (match, userRole) =>
      match.handlers
        .slice(0, -1)
        .filter((handler) => handler !== requireAuth && !handler.schema)
        .every((guard) => {
          let passed = false;
          const res = { status: () => res, json: () => res };
          guard({ userRole, body: {}, query: {}, params: {} }, res, () => {
            passed = true;
          });
          return passed;
        });

    for (const match of [del, findRoute("PUT", ["color-names"])]) {
      expect(match.handlers).toContain(requireAuth);
      expect(guardsPass(match, "customer")).toBe(false);
      expect(guardsPass(match, "admin")).toBe(true);
    }
  });
});

describe("PATCH /orders/admin/:id/status", () => {
  it("drops null payment fields instead of passing them on", () => {
    const result = runRoute("PATCH", "/orders/admin/o1/status", {
      body: { status: "paid", paymentMethod: null, paymentTxnId: null },
    });
    expect(result.body).toEqual({ status: "paid" });
  });
});

describe("routes without a body schema pass the body through", () => {
  const cases = [
    ["POST", "/products", { name: "Telefon", price: "1000", stockRows: "[]", variants: "[]" }],
    ["PUT", "/products/p1", { name: "Telefon", price: "1000", stockRows: "[]" }],
    ["POST", "/auth/reset-password", { token: "t", password: "Abcdefg1!" }],
    ["POST", "/auth/change-password", { currentPassword: "Old1!pass", newPassword: "New1!pass" }],
    ["POST", "/coupons/apply", { code: "KOD", items: [{ id: "p1", qty: 2 }], subtotal: 100 }],
    [
      "POST",
      "/contact/messages",
      { name: "Ayşe", email: "a@b.co", subject: "Soru", message: "Merhaba, bir sorum var.", hp: "" },
    ],
  ];

  for (const [method, path, body] of cases) {
    it(`${method} ${path}`, () => {
      const result = runRoute(method, path, { body });
      expect(result.reached).toBe(true);
      expect(result.body).toEqual(body);
    });
  }

  it("admin order search and export keep the query untouched", () => {
    const query = { q: "CL-1", status: "paid", from: "2026-01-01", to: "2026-02-01", page: "2" };
    for (const path of ["/orders/admin", "/orders/admin/export"]) {
      const result = runRoute("GET", path, { query });
      expect(result.reached).toBe(true);
      expect(result.query).toEqual(query);
    }
  });

  it("contact messages resolve the signed-in user so the message is linked", () => {
    const match = findRoute("POST", ["contact", "messages"]);
    expect(match.handlers).toContain(optionalAuth);
  });

  it("the retired POST /orders does not validate, so clients always get its 410", () => {
    const match = findRoute("POST", ["orders"]);
    expect(match.handlers.some((handler) => handler.schema)).toBe(false);
  });
});
