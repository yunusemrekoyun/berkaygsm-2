import { describe, expect, it, vi } from "vitest";

const sendEmail = vi.fn(async () => ({ ok: true }));
vi.mock("../emailService.js", async (importOriginal) => ({
  ...(await importOriginal()),
  sendEmail,
}));

const {
  buildOrderAttentionEmail,
  buildPaymentResolvedCustomerEmail,
  buildPaymentReviewEmail,
  sendPaymentResolvedCustomerEmail,
  sendPaymentReviewAdminEmail,
} = await import("./paymentReview.js");

describe("payment review e-mails", () => {
  it("describes a parked payment in Turkish with the reason and amounts", () => {
    const mail = buildPaymentReviewEmail({
      session: {
        referanceNo: "pn_1",
        pricing: { total: 100 },
        customer: { fullName: "Ayşe <b>Yılmaz</b>", email: "ayse@example.com" },
        lastError: { code: "AMOUNT_MISMATCH" },
      },
      paidAmount: 90,
    });
    expect(mail.subject).toBe("Ödeme kontrol bekliyor: pn_1");
    expect(mail.text).toContain("Ödenen tutar sipariş tutarından düşük");
    expect(mail.html).toContain("Ayşe &lt;b&gt;Yılmaz&lt;/b&gt;");
    expect(mail.html).toContain("/admin/payment-review");
    expect(`${mail.html}${mail.text}`).not.toMatch(/Berkay/i);
    expect(mail.replyTo).toBe("ayse@example.com");
  });

  it("lists stock shortfalls and duplicate payments for a flagged order", () => {
    const mail = buildOrderAttentionEmail({
      order: {
        orderNumber: "AYY-1",
        total: 100,
        customer: {},
        flags: {
          stockShortfall: [{ productName: "Kılıf", color: "Siyah", missing: 2 }],
          possibleDuplicatePayment: true,
          duplicateOrderNumbers: ["AYY-0"],
        },
      },
    });
    expect(mail.text).toContain("Kılıf (Siyah): 2 adet eksik");
    expect(mail.text).toContain("AYY-0");
  });

  it("says when a coupon discount was given without counting a use", () => {
    const mail = buildOrderAttentionEmail({
      order: { orderNumber: "AYY-2", total: 90, customer: {}, flags: { couponNotConsumed: "TEKSEFER" } },
    });
    expect(mail.text).toContain("Kupon TEKSEFER limiti dolduğu için tüketilemedi");
  });

  it("sends to MAIL_ADMIN_INBOX", async () => {
    process.env.MAIL_ADMIN_INBOX = "owner@example.com";
    await sendPaymentReviewAdminEmail({ session: { referanceNo: "pn_2", lastError: { code: "ORPHAN_PAYMENT" }, orphan: true } });
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "owner@example.com" }));
    delete process.env.MAIL_ADMIN_INBOX;
  });

  it("tells the customer the review is closed without an order", async () => {
    const session = {
      referanceNo: "pn_2",
      pricing: { total: 100 },
      verification: { paidAmount: 90 },
      customer: { fullName: "Ayşe Yılmaz", email: "ayse@example.com" },
    };
    const mail = buildPaymentResolvedCustomerEmail({ session });
    expect(mail.subject).toBe("Ödemenizin incelemesi tamamlandı");
    expect(mail.text).toContain("Merhaba Ayşe Yılmaz,");
    expect(mail.text).toContain("Bu ödeme için sipariş oluşturulmadı.");
    expect(mail.text).toContain("pn_2");
    expect(`${mail.html}${mail.text}`).not.toMatch(/Berkay/i);

    sendEmail.mockClear();
    await sendPaymentResolvedCustomerEmail({ session });
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "ayse@example.com" }));

    sendEmail.mockClear();
    const skipped = await sendPaymentResolvedCustomerEmail({ session: { ...session, orphan: true } });
    expect(skipped.skipped).toBe(true);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
