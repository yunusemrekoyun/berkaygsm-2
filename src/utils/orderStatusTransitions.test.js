import { describe, expect, it } from "vitest";
import {
  describeStatusChange,
  getAllowedNextStatuses,
  getTransitionError,
  isTransitionAllowed,
} from "./orderStatusTransitions.js";

describe("order status transitions", () => {
  it("allows the normal forward path and cancellation", () => {
    expect(isTransitionAllowed("pending", "paid")).toBe(true);
    expect(isTransitionAllowed("paid", "shipped")).toBe(true);
    expect(isTransitionAllowed("shipped", "completed")).toBe(true);
    expect(isTransitionAllowed("paid", "cancelled")).toBe(true);
    expect(isTransitionAllowed("shipped", "cancelled")).toBe(true);
  });

  it("rejects repeats, going back and leaving cancelled", () => {
    expect(getTransitionError("shipped", "shipped")).toBe("Sipariş zaten bu durumda");
    expect(isTransitionAllowed("shipped", "paid")).toBe(false);
    expect(isTransitionAllowed("completed", "shipped")).toBe(false);
    expect(isTransitionAllowed("pending", "shipped")).toBe(false);
    expect(getAllowedNextStatuses("cancelled")).toEqual([]);
    expect(getTransitionError("cancelled", "paid")).toContain("İptal Edildi");
    expect(getTransitionError("paid", "lost")).toBe("Geçersiz durum");
  });

  it("explains a cancellation of a paid order, including the manual refund", () => {
    const lines = describeStatusChange(
      {
        status: "shipped",
        payment: { status: "success" },
        accounting: { stockApplied: true },
        coupon: { code: "HOSGELDIN" },
        shipment: { status: "created" },
      },
      "cancelled"
    );
    const text = lines.join("\n");
    expect(text).toContain("stoğa geri");
    expect(text).toContain("kupon");
    expect(text).toContain("iptal e-postası");
    expect(text).toContain("Paynet panelinden");
    expect(text).toContain("MNG panelinden");
  });

  it("does not mention a refund for an unpaid order", () => {
    const text = describeStatusChange({ status: "pending", payment: { status: "pending" } }, "cancelled").join(
      "\n"
    );
    expect(text).not.toContain("Paynet");
    expect(text).not.toContain("stoğa");
  });

  it("explains shipping: MNG record and customer e-mail", () => {
    const text = describeStatusChange({ status: "paid" }, "shipped").join("\n");
    expect(text).toContain("MNG Kargo'da gönderi kaydı oluşturulur");
    expect(text).toContain("kargoya verildi");
  });
});
