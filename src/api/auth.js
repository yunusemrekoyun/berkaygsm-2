import { clearAuthState, http, setAccessToken, setUser } from "./client.js";

export const authApi = {
  async register({
    firstName,
    lastName,
    email,
    phone,
    password,
    maintenanceAnnouncementsEnabled,
    termsAccepted,
    privacyNoticeAcknowledged,
    marketingConsent,
    turnstileToken,
    role = "user",
  }) {
    const data = await http("/auth/register", {
      method: "POST",
      body: {
        firstName,
        lastName,
        email,
        phone,
        password,
        maintenanceAnnouncementsEnabled,
        termsAccepted,
        privacyNoticeAcknowledged,
        marketingConsent,
        turnstileToken,
        role,
      },
    });
    setAccessToken(data.accessToken);
    setUser(data.user);
    return data;
  },
  async login({ email, password, turnstileToken }) {
    const data = await http("/auth/login", {
      method: "POST",
      body: { email, password, turnstileToken },
    });
    setAccessToken(data.accessToken);
    setUser(data.user);
    return data;
  },
  async forgotPassword({ email, turnstileToken }) {
    return http("/auth/forgot-password", {
      method: "POST",
      body: { email, turnstileToken },
    });
  },
  async resetPassword({ token, password }) {
    const data = await http("/auth/reset-password", {
      method: "POST",
      body: { token, password },
    });
    // The server logged this account out everywhere, this browser included.
    clearAuthState();
    return data;
  },
  async changePassword({ currentPassword, newPassword }) {
    const data = await http("/auth/change-password", {
      method: "POST",
      auth: true,
      body: { currentPassword, newPassword },
    });
    if (data?.accessToken) setAccessToken(data.accessToken);
    return data;
  },
  async me() {
    const data = await http("/auth/me", { auth: true });
    if (data?.user) setUser(data.user);
    return data?.user || null;
  },
  async logout() {
    try {
      await http("/auth/logout", { method: "POST" });
    } catch {
      /* ignore */
    }
    setAccessToken(null);
    setUser(null);
  },
};
