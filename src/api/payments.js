import { http } from "./client.js";

export const paymentApi = {
  async initializePaynetCheckout({
    addressId,
    addressSnapshot = null,
    guestCustomer = null,
    items,
    couponCode = null,
    note = null,
    identityNumber = null,
    legalConsent = null,
    expectedTotal = null,
    auth = true,
  }) {
    const body = { items };
    if (addressId) body.addressId = addressId;
    if (couponCode != null) body.couponCode = couponCode;
    if (addressSnapshot) body.addressSnapshot = addressSnapshot;
    if (guestCustomer) body.guestCustomer = guestCustomer;
    if (note) body.note = note;
    if (identityNumber) body.identityNumber = identityNumber;
    if (legalConsent) body.legalConsent = legalConsent;
    if (Number.isFinite(Number(expectedTotal)) && expectedTotal !== null) {
      body.expectedTotal = Number(expectedTotal);
    }
    return http("/payments/paynet/initialize", {
      method: "POST",
      auth,
      body,
    });
  },
};
