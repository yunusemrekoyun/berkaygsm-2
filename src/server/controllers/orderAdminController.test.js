import { beforeEach, describe, expect, it, vi } from "vitest";

const updateOne = vi.fn();
const findOne = vi.fn();
const find = vi.fn();
const countDocuments = vi.fn();
const findOneAndUpdate = vi.fn();
vi.mock("../models/Order.js", () => ({
  default: {
    findOneAndUpdate: (...args) => findOneAndUpdate(...args),
    updateOne: (...args) => updateOne(...args),
    findOne: (...args) => findOne(...args),
    find: (...args) => find(...args),
    countDocuments: (...args) => countDocuments(...args),
  },
}));
const userFind = vi.fn();
vi.mock("../models/User.js", () => ({
  default: {
    find: (...args) => {
      userFind(...args);
      const chain = { select: () => chain, limit: () => chain, lean: async () => [{ _id: "u1" }] };
      return chain;
    },
  },
}));
vi.mock("./orderController.js", () => ({ shapeOrder: (order) => ({ id: String(order._id) }) }));
vi.mock("../services/printJobService.js", () => ({
  findLatestPrintJobForOrder: vi.fn(async () => null),
  getLatestPrintJobMap: vi.fn(async () => new Map()),
}));
const readFile = vi.fn();
vi.mock("fs", () => ({ promises: { readFile: (...args) => readFile(...args) } }));
const removeStoredOrderInvoicePdf = vi.fn(async () => {});
const saveOrderInvoicePdf = vi.fn();
vi.mock("../services/orderInvoicePdfService.js", () => ({
  buildOrderInvoiceDownloadName: (order) => `${order.orderNumber}-fatura.pdf`,
  removeStoredOrderInvoicePdf: (...args) => removeStoredOrderInvoicePdf(...args),
  resolveOrderInvoicePdfPath: (pdf) => `/media/${pdf.storagePath}`,
  saveOrderInvoicePdf: (...args) => saveOrderInvoicePdf(...args),
}));
const sendInvoiceCustomerEmail = vi.fn();
vi.mock("../services/mail/invoice.js", () => ({ sendInvoiceCustomerEmail }));

const {
  deliverInvoiceByEmail,
  downloadMyOrderInvoicePdf,
  exportAdminOrders,
  listAdminOrders,
  MAX_EXPORT_ROWS,
  storeInvoicePdf,
  uploadOrderInvoicePdf,
} = await import("./orderAdminController.js");

function mockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    status(code) {
      res.statusCode = code;
      return res;
    },
    setHeader(key, value) {
      res.headers[key.toLowerCase()] = value;
      return res;
    },
    json(payload) {
      res.body = payload;
      return res;
    },
    send(payload) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

const ORDER_ID = "64b000000000000000000021";
const order = {
  _id: ORDER_ID,
  orderNumber: "AYY-1",
  invoicePdf: { storagePath: "private/order-invoices/x/invoice.pdf", emailedAt: null },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("invoice e-mail", () => {
  it("claims the order before sending and sends once", async () => {
    updateOne.mockResolvedValueOnce({ modifiedCount: 1 });
    sendInvoiceCustomerEmail.mockResolvedValueOnce({ ok: true });
    const doc = structuredClone(order);
    const status = await deliverInvoiceByEmail(doc, Buffer.from("%PDF-"));
    expect(status).toBe("sent");
    expect(updateOne.mock.calls[0][0]).toMatchObject({
      _id: ORDER_ID,
      "invoicePdf.emailedAt": null,
    });
    expect(sendInvoiceCustomerEmail).toHaveBeenCalledWith(
      expect.objectContaining({ filename: "AYY-1-fatura.pdf" })
    );
    expect(doc.invoicePdf.emailedAt).toBeInstanceOf(Date);
  });

  it("does not send when the invoice was already e-mailed", async () => {
    updateOne.mockResolvedValueOnce({ modifiedCount: 0 });
    expect(await deliverInvoiceByEmail(structuredClone(order), Buffer.from("x"))).toBe("already_sent");
    expect(sendInvoiceCustomerEmail).not.toHaveBeenCalled();
  });

  it("releases the claim when the mail fails", async () => {
    updateOne.mockResolvedValue({ modifiedCount: 1 });
    sendInvoiceCustomerEmail.mockResolvedValueOnce({ ok: false, error: "smtp" });
    expect(await deliverInvoiceByEmail(structuredClone(order), Buffer.from("x"))).toBe("failed");
    expect(updateOne).toHaveBeenCalledTimes(2);
    expect(updateOne.mock.calls[1][1]).toEqual({ $set: { "invoicePdf.emailedAt": null } });

    sendInvoiceCustomerEmail.mockResolvedValueOnce({ ok: false, skipped: true });
    expect(await deliverInvoiceByEmail(structuredClone(order), Buffer.from("x"))).toBe("no_recipient");
  });
});

describe("customer invoice download", () => {
  it("only serves the logged-in owner's order", async () => {
    findOne.mockResolvedValue(null);
    const res = mockRes();
    await downloadMyOrderInvoicePdf({ userId: "u9", params: { id: ORDER_ID } }, res);
    expect(res.statusCode).toBe(404);
    expect(findOne.mock.calls[0][0]).toEqual({ _id: ORDER_ID, user: "u9" });
    expect(findOne.mock.calls[1][0]).toEqual({ orderNumber: ORDER_ID, user: "u9" });
  });

  it("streams the PDF as an attachment", async () => {
    findOne.mockResolvedValue(order);
    readFile.mockResolvedValue(Buffer.from("%PDF-1.4"));
    const res = mockRes();
    await downloadMyOrderInvoicePdf({ userId: "u1", params: { id: "AYY-1" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="AYY-1-fatura.pdf"/);
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });

  it("returns 404 when there is no invoice", async () => {
    findOne.mockResolvedValue({ ...order, invoicePdf: null });
    const res = mockRes();
    await downloadMyOrderInvoicePdf({ userId: "u1", params: { id: "AYY-1" } }, res);
    expect(res.statusCode).toBe(404);
  });
});

describe("admin list and export", () => {
  function chain(result) {
    const c = {
      sort: () => c,
      populate: () => c,
      skip: () => c,
      limit: () => c,
      lean: async () => result,
      then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
    };
    return c;
  }

  it("searches registered users too", async () => {
    find.mockReturnValue(chain([{ _id: ORDER_ID }]));
    countDocuments.mockResolvedValue(1);
    const res = mockRes();
    await listAdminOrders({ query: { q: "Ayşe", page: "1" } }, res);
    expect(userFind).toHaveBeenCalled();
    expect(find.mock.calls[0][0].$or).toContainEqual({ user: { $in: ["u1"] } });
    expect(res.body.pagination).toEqual({ page: 1, limit: 20, total: 1, pages: 1 });
  });

  it("exports a CSV with BOM", async () => {
    countDocuments.mockResolvedValue(1);
    find.mockReturnValue(chain([{ orderNumber: "AYY-9", items: [], subtotal: 1, shipping: 0, total: 1 }]));
    const res = mockRes();
    await exportAdminOrders({ query: { status: "paid" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="siparisler-\d{4}-\d{2}-\d{2}\.csv"$/);
    const text = res.body.toString("utf8");
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain("AYY-9");
    expect(find.mock.calls[0][0]).toEqual({ status: "paid" });
  });

  it("refuses very large exports", async () => {
    countDocuments.mockResolvedValue(MAX_EXPORT_ROWS + 1);
    const res = mockRes();
    await exportAdminOrders({ query: {} }, res);
    expect(res.statusCode).toBe(400);
    expect(find).not.toHaveBeenCalled();
  });
});

describe("invoice upload", () => {
  const newPdf = {
    storagePath: "private/order-invoices/x/new/invoice.pdf",
    originalName: "fatura.pdf",
    filename: "invoice.pdf",
    mimeType: "application/pdf",
    bytes: 5,
    uploadedAt: new Date("2026-12-01T10:00:00Z"),
    uploadedBy: "64b000000000000000000099",
  };

  it("stores the file fields atomically without touching emailedAt", async () => {
    findOneAndUpdate.mockReturnValueOnce({
      lean: async () => ({ invoicePdf: { storagePath: "old.pdf", emailedAt: null } }),
    });
    const previous = await storeInvoicePdf(ORDER_ID, newPdf);
    expect(previous).toEqual({ storagePath: "old.pdf", emailedAt: null });

    const [filter, update, options] = findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({ _id: ORDER_ID });
    expect(options).toMatchObject({ new: false });
    const merged = update[0].$set.invoicePdf.$mergeObjects;
    // Existing subdocument (with its emailedAt) sits between the default and the new fields.
    expect(merged[1]).toEqual({ $ifNull: ["$invoicePdf", {}] });
    expect(merged[2].$literal).not.toHaveProperty("emailedAt");
    expect(merged[2].$literal.storagePath).toBe(newPdf.storagePath);
    expect(String(merged[3].uploadedBy.$literal)).toBe(newPdf.uploadedBy);
  });

  it("populates the customer before mailing and removes the old file", async () => {
    const calls = [];
    const doc = {
      _id: ORDER_ID,
      orderNumber: "AYY-1",
      invoicePdf: { storagePath: "old.pdf", emailedAt: null },
      populate: vi.fn(async () => {
        calls.push("populate");
      }),
    };
    findOne.mockResolvedValueOnce(doc);
    saveOrderInvoicePdf.mockResolvedValueOnce(newPdf);
    findOneAndUpdate.mockReturnValueOnce({
      lean: async () => ({ invoicePdf: { storagePath: "old.pdf", emailedAt: null } }),
    });
    updateOne.mockImplementationOnce(async () => {
      calls.push("claim");
      return { modifiedCount: 1 };
    });
    sendInvoiceCustomerEmail.mockResolvedValueOnce({ ok: true });

    const res = mockRes();
    await uploadOrderInvoicePdf(
      { params: { id: ORDER_ID }, file: { buffer: Buffer.from("%PDF-") }, userId: "u1" },
      res
    );

    expect(res.statusCode).toBe(201);
    expect(res.body.invoiceEmail.status).toBe("sent");
    expect(calls).toEqual(["populate", "claim"]);
    expect(removeStoredOrderInvoicePdf).toHaveBeenCalledWith(
      expect.objectContaining({ storagePath: "old.pdf" })
    );
    expect(doc.invoicePdf.storagePath).toBe(newPdf.storagePath);
  });
});
