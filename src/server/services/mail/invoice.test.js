import { beforeEach, describe, expect, it, vi } from "vitest";

const sendEmail = vi.fn(async () => ({ ok: true }));
vi.mock("../emailService.js", async (importOriginal) => ({
  ...(await importOriginal()),
  sendEmail: (...args) => sendEmail(...args),
}));

const { buildInvoiceEmail, getInvoiceRecipient, sendInvoiceCustomerEmail } = await import(
  "./invoice.js"
);

const pdf = Buffer.from("%PDF-1.4 test");

beforeEach(() => {
  sendEmail.mockClear();
});

describe("invoice e-mail", () => {
  it("attaches the PDF and never links to the media host", () => {
    const mail = buildInvoiceEmail({
      order: { orderNumber: "AYY-1", total: 99.9, customer: { fullName: "Ayşe" }, user: "u1" },
      pdf,
      filename: "AYY-1-fatura.pdf",
    });
    expect(mail.subject).toBe("Faturanız: AYY-1");
    expect(mail.attachments).toEqual([
      { filename: "AYY-1-fatura.pdf", content: pdf, contentType: "application/pdf" },
    ]);
    expect(mail.html).toContain("Merhaba Ayşe,");
    expect(mail.html).not.toContain("/private/");
    expect(mail.text).toContain("Siparişler bölümünden");
  });

  it("tells guests to keep the e-mail", () => {
    const mail = buildInvoiceEmail({ order: { orderNumber: "AYY-2", customer: { isGuest: true } }, pdf });
    expect(mail.text).toContain("bu e-postayı saklayın");
    expect(mail.attachments[0].filename).toBe("AYY-2-fatura.pdf");
  });

  it("picks the customer address", () => {
    expect(getInvoiceRecipient({ customer: { email: "a@example.com" } })).toBe("a@example.com");
    expect(getInvoiceRecipient({ user: { email: "b@example.com" } })).toBe("b@example.com");
    expect(getInvoiceRecipient({ payment: { payer: { email: "c@example.com" } } })).toBe("c@example.com");
  });

  it("skips orders without an e-mail", async () => {
    expect(await sendInvoiceCustomerEmail({ order: { orderNumber: "X" }, pdf })).toEqual({
      ok: false,
      skipped: true,
    });
    expect(sendEmail).not.toHaveBeenCalled();
    await sendInvoiceCustomerEmail({ order: { orderNumber: "X", customer: { email: "a@example.com" } }, pdf });
    expect(sendEmail.mock.calls[0][0]).toMatchObject({ to: "a@example.com" });
  });
});
