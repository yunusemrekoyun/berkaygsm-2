import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const sendMail = vi.fn();
vi.mock("nodemailer", () => ({
  default: { createTransport: vi.fn(() => ({ sendMail })) },
}));

vi.stubEnv("MAIL_FROM_ADDRESS", "shop@example.com");
vi.stubEnv("MAIL_APP_PASSWORD", "app-password");
afterAll(() => vi.unstubAllEnvs());

const { buildOrderLegalAttachments, legalDocumentToHtml } = await import("./orderContract.js");
const { sendEmail, sendOrderCustomerEmail } = await import("../emailService.js");
const { buildLegalDocument, LEGAL_DOCUMENT_KEYS, LEGAL_DOCUMENT_VERSION } = await import(
  "../../legal/index.js"
);

const order = {
  orderNumber: "CL-1001",
  createdAt: new Date("2026-12-01T10:00:00Z"),
  customer: { fullName: "Ayşe <Yılmaz>", email: "ayse@example.com" },
  address: { fullName: "Ayşe Yılmaz", phone: "5551112233", addressLine: "Atatürk Cd. 1", city: "Kütahya", district: "Merkez" },
  items: [{ kind: "product", name: "Kılıf", qty: 2, unitPrice: 150 }],
  subtotal: 300,
  shipping: 0,
  shippingName: "MNG Kargo",
  total: 300,
  legalConsent: { version: LEGAL_DOCUMENT_VERSION, acceptedAt: new Date() },
};

describe("order legal attachments", () => {
  beforeEach(() => {
    sendMail.mockReset().mockResolvedValue({ messageId: "m1" });
  });

  it("renders both filled documents as escaped HTML attachments", () => {
    const attachments = buildOrderLegalAttachments(order);
    expect(attachments.map((a) => a.filename)).toEqual([
      "on-bilgilendirme-formu-CL-1001.html",
      "mesafeli-satis-sozlesmesi-CL-1001.html",
    ]);
    const [pre, contract] = attachments;
    expect(pre.contentType).toMatch(/text\/html/);
    expect(pre.content).toContain("Ön Bilgilendirme Formu");
    expect(contract.content).toContain("Mesafeli Satış Sözleşmesi");
    expect(contract.content).toContain("Ayşe &lt;Yılmaz&gt;");
    expect(contract.content).not.toContain("<Yılmaz>");
    expect(contract.content).toContain("Kılıf");
    expect(contract.content).toContain("CL-1001");
  });

  it("covers every block type", () => {
    const doc = buildLegalDocument(LEGAL_DOCUMENT_KEYS.distanceSales, {});
    const html = legalDocumentToHtml(doc);
    expect(html).toContain("<ul>");
    expect(html).toContain('<table class="fields">');
  });

  it("attaches the documents to the customer confirmation mail", async () => {
    const result = await sendOrderCustomerEmail({ order });
    expect(result.ok).toBe(true);
    const mail = sendMail.mock.calls[0][0];
    expect(mail.to).toBe("ayse@example.com");
    expect(mail.attachments).toHaveLength(2);
    expect(mail.text).toContain("ekinde yer almaktadır");
    expect(mail.html).toContain("ekinde yer almaktadır");
    expect(mail.html).toContain("Sözleşme belgeleriniz");
  });

  it("keeps sendEmail backward compatible without attachments", async () => {
    await sendEmail({ to: "a@example.com", subject: "s", html: "<p>x</p>", text: "x" });
    expect(sendMail.mock.calls[0][0]).not.toHaveProperty("attachments");
  });

  it("logs and reports failure without throwing", async () => {
    sendMail.mockRejectedValueOnce(new Error("smtp down"));
    await expect(sendEmail({ to: "a@example.com", subject: "s", text: "x" })).resolves.toMatchObject({
      ok: false,
      error: "smtp down",
    });
  });
});
