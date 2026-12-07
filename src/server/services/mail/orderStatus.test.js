import { describe, expect, it } from "vitest";
import {
  buildOrderCancelledEmail,
  buildOrderDeliveredEmail,
  buildTrackingBlock,
  buildTrackingNumberEmail,
  getCustomerEmail,
} from "./orderStatus.js";

const order = {
  orderNumber: "AYY-20261208-ABC",
  customer: { fullName: "Ayşe Yılmaz", email: "ayse@example.com" },
  total: 499.9,
  payment: { status: "success", amount: 499.9 },
};

describe("order status e-mails", () => {
  it("shows the tracking number, with MNG's link when there is one", () => {
    expect(buildTrackingBlock({})).toEqual({ html: "", text: "" });

    const withLink = buildTrackingBlock({ barcode: "MNG123", trackingUrl: "https://mng.example/t/1" });
    expect(withLink.html).toContain("MNG123");
    expect(withLink.html).toContain('href="https://mng.example/t/1"');
    expect(withLink.text).toContain("Takip linki: https://mng.example/t/1");

    const unsafe = buildTrackingBlock({ barcode: "MNG123", trackingUrl: "javascript:alert(1)" });
    expect(unsafe.html).not.toContain("javascript:");
    expect(unsafe.html).toContain("mngkargo.com.tr");
  });

  it("builds the tracking number e-mail", () => {
    const mail = buildTrackingNumberEmail({ order, barcode: "MNG123" });
    expect(mail.subject).toBe("Kargo takip numaranız: AYY-20261208-ABC");
    expect(mail.text).toContain("Takip numarası: MNG123");
    expect(mail.html).toContain("Ayşe Yılmaz");
  });

  it("invites a review on the delivered e-mail and escapes product names", () => {
    const mail = buildOrderDeliveredEmail({
      order,
      reviewLinks: [
        { name: "Kılıf <b>", url: "https://www.ceplife.com/product/kilif" },
        { name: "Kötü", url: "javascript:alert(1)" },
      ],
    });
    expect(mail.subject).toBe("Siparişiniz teslim edildi: AYY-20261208-ABC");
    expect(mail.html).toContain("Kılıf &lt;b&gt;");
    expect(mail.html).toContain("https://www.ceplife.com/product/kilif");
    expect(mail.html).not.toContain("javascript:");
    expect(mail.text).toContain("teşekkür");
  });

  it("says the refund goes through the payment provider only when paid", () => {
    const paid = buildOrderCancelledEmail({ order });
    expect(paid.subject).toBe("Siparişiniz iptal edildi: AYY-20261208-ABC");
    expect(paid.text).toContain("ödeme kuruluşu aracılığıyla");
    expect(paid.text).toContain("499,90");

    const unpaid = buildOrderCancelledEmail({
      order: { ...order, payment: { status: "pending" } },
    });
    expect(unpaid.text).toContain("ödeme alınmadı");
    expect(unpaid.text).not.toContain("iadesi");
  });

  it("finds the customer address from the snapshot or the account", () => {
    expect(getCustomerEmail(order)).toBe("ayse@example.com");
    expect(getCustomerEmail({ user: { email: "u@example.com" } })).toBe("u@example.com");
    expect(getCustomerEmail({})).toBe("");
  });
});
