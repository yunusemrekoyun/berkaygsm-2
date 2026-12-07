import { http } from "./client.js";

const BASE = "/payments/paynet";

export const paymentReviewApi = {
  // Public: result page checks the payment by its opaque reference.
  async status(ref) {
    return http(`${BASE}/status?ref=${encodeURIComponent(ref)}`, { ui: false, cache: "no-store" });
  },

  async listSessions() {
    return http(`${BASE}/review-sessions`, { auth: true });
  },
  // force: the admin confirmed the payment in the Paynet panel although
  // Paynet could not confirm it right now.
  async convertSession(id, { note = "", force = false } = {}) {
    return http(`${BASE}/review-sessions/${encodeURIComponent(id)}/convert`, {
      method: "POST",
      auth: true,
      body: force ? { note, force: true } : { note },
    });
  },
  async resolveSession(id, note) {
    return http(`${BASE}/review-sessions/${encodeURIComponent(id)}/resolve`, {
      method: "POST",
      auth: true,
      body: { note },
    });
  },

  async listFlaggedOrders() {
    return http(`${BASE}/flagged-orders`, { auth: true });
  },
  async resolveFlaggedOrder(id, note = "") {
    return http(`${BASE}/flagged-orders/${encodeURIComponent(id)}/resolve`, {
      method: "POST",
      auth: true,
      body: { note },
    });
  },
};
