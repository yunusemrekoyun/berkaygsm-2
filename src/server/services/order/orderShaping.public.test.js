import { describe, expect, it } from "vitest";
import { shapeCustomerOrder, shapePublicOrder } from "./orderShaping.js";

const order = {
  _id: "65f000000000000000000001",
  orderNumber: "AYY-1001",
  status: "pending",
  items: [],
  customer: { name: "Ayşe", email: "ayse@example.com", phone: "+905551112233" },
  address: { addressLine: "Atatürk Cad. 1", district: "Merkez", city: "Kütahya", phone: "+905551112233" },
  legalConsent: { version: "2026-11", acceptedAt: new Date("2026-12-01T10:00:00Z") },
};

describe("shapePublicOrder", () => {
  it("drops the accepted legal documents from the masked guest view", () => {
    const shaped = shapePublicOrder(order);
    expect(shaped).not.toHaveProperty("legalConsent");
    expect(shaped.customer.email).toBe("ay***@example.com");
  });

  it("keeps them for the signed-in customer view", () => {
    expect(shapeCustomerOrder(order).legalConsent?.version).toBe("2026-11");
  });
});
