// Renders every order / contact / maintenance mail with fixed inputs and
// compares the full message (subject, html, text, headers) to a stored
// snapshot, so moving the templates between modules cannot change the output.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendMail = vi.fn();
vi.mock("nodemailer", () => ({
  default: { createTransport: vi.fn(() => ({ sendMail })) },
}));

vi.stubEnv("MAIL_FROM_ADDRESS", "shop@example.com");
vi.stubEnv("MAIL_APP_PASSWORD", "app-password");
vi.stubEnv("MAIL_FROM_NAME", "CepLife");
vi.stubEnv("MAIL_ADMIN_INBOX", "admin@example.com");
vi.stubEnv("MAIL_PUBLIC_BASE_URL", "https://shop.example.com/");
vi.stubEnv("MAINTENANCE_ANNOUNCEMENT_SECRET", "snapshot-secret");
afterAll(() => vi.unstubAllEnvs());

const {
  sendOrderCustomerEmail,
  sendOrderAdminEmail,
  sendOrderShippedEmail,
  sendContactMessageAdminEmail,
  sendMaintenanceAnnouncementEmail,
} = await import("../emailService.js");
const { LEGAL_DOCUMENT_VERSION } = await import("../../legal/index.js");
const { registerColorNames } = await import("../../../utils/colors.js");

// Colours are stored as codes. #4D1821 has a name; #E8F2FF has none and is
// shown with the nearest palette name. No mail may print a code.
registerColorNames([{ value: "#4D1821", labels: { tr: "Bordo", en: "Burgundy" } }]);
const PRODUCT_COLOR_CODES = /#(000000|4D1821|E8F2FF)|4D1821|E8F2FF/i;

const FIXED_NOW = new Date("2026-12-08T09:30:00Z");

const fullOrder = {
  orderNumber: "CL-2001",
  status: "paid",
  createdAt: new Date("2026-12-01T10:15:00Z"),
  customer: { fullName: "Ayşe <Yılmaz>", email: "ayse@example.com", phone: "5551112233" },
  address: {
    fullName: "Ayşe Yılmaz",
    phone: "5551112233",
    addressLine: "Atatürk Cd. 1 & 2",
    district: "Merkez",
    city: "Kütahya",
    postalCode: "43000",
  },
  items: [
    { name: "Kılıf \"Pro\"", qty: 2, unitPrice: 150, variant: { color: "#000000", size: "M" } },
    { name: "Şarj Kablosu", unitPrice: 89.9, variant: { color: "#4D1821" } },
    { qty: 1, unitPrice: 0 },
  ],
  subtotal: 389.9,
  shipping: 49.9,
  shippingName: "MNG Kargo",
  total: 369.8,
  pricing: { standardDiscountAmount: 50, stackedDiscountAmount: 19.3, couponDiscountAmount: 70 },
  coupon: { code: "YILBASI" },
  note: "Lütfen <b>zile</b> basmayın.",
  payment: { status: "success" },
  legalConsent: { version: LEGAL_DOCUMENT_VERSION, acceptedAt: new Date("2026-12-01T10:14:00Z") },
  tracking: { barcode: "MNG-OLD", trackingUrl: "https://mng.example/t/old" },
};

const minimalOrder = {
  orderNumber: "CL-2002",
  status: "pending",
  items: [{ name: "Ekran Koruyucu", qty: 1, unitPrice: 120, variant: { color: "#E8F2FF" } }],
  subtotal: 120,
  shipping: 0,
  total: 120,
};

const user = { _id: "u1", email: "hesap@example.com", firstName: "Mehmet", lastName: "Kaya", phone: "5559998877" };

function lastMail() {
  expect(sendMail).toHaveBeenCalledTimes(1);
  const mail = sendMail.mock.calls[0][0];
  // Body, text and the attached contracts show colour names, never codes.
  expect(JSON.stringify(mail)).not.toMatch(PRODUCT_COLOR_CODES);
  return mail;
}

describe("mail template snapshots", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FIXED_NOW);
    sendMail.mockReset().mockResolvedValue({ messageId: "m1" });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("order received, customer, full order", async () => {
    const result = await sendOrderCustomerEmail({ order: fullOrder, user: null });
    expect(result).toEqual({ ok: true, messageId: "m1" });
    expect(lastMail()).toMatchSnapshot();
  });

  it("order received, customer, minimal order with account user", async () => {
    await sendOrderCustomerEmail({ order: minimalOrder, user });
    expect(lastMail()).toMatchSnapshot();
  });

  it("order received, customer, skipped without e-mail", async () => {
    await expect(sendOrderCustomerEmail({ order: minimalOrder })).resolves.toEqual({
      ok: false,
      skipped: true,
    });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("order received, admin, full order", async () => {
    await sendOrderAdminEmail({ order: fullOrder, user });
    expect(lastMail()).toMatchSnapshot();
  });

  it("order received, admin, minimal order", async () => {
    await sendOrderAdminEmail({ order: minimalOrder });
    expect(lastMail()).toMatchSnapshot();
  });

  it("shipped, explicit tracking", async () => {
    await sendOrderShippedEmail({
      order: { ...fullOrder, status: "shipped" },
      barcode: "MNG123",
      trackingUrl: "https://mng.example/t/123",
    });
    expect(lastMail()).toMatchSnapshot();
  });

  it("shipped, tracking from order", async () => {
    await sendOrderShippedEmail({ order: { ...fullOrder, status: "shipped" }, user });
    expect(lastMail()).toMatchSnapshot();
  });

  it("shipped, no tracking yet", async () => {
    await sendOrderShippedEmail({ order: { ...minimalOrder, status: "shipped" }, user });
    expect(lastMail()).toMatchSnapshot();
  });

  it("shipped, manual parcel without tracking", async () => {
    await sendOrderShippedEmail({ order: { ...minimalOrder, status: "shipped" }, user, manual: true });
    expect(lastMail()).toMatchSnapshot();
  });

  it("shipped, skipped without e-mail", async () => {
    await expect(sendOrderShippedEmail({ order: minimalOrder })).resolves.toEqual({
      ok: false,
      skipped: true,
    });
  });

  it("contact message, admin", async () => {
    await sendContactMessageAdminEmail({
      message: {
        name: "Ali <Veli>",
        email: "ali@example.com",
        phone: "5550001122",
        subject: "İade & değişim",
        message: "Merhaba,\nsiparişim hakkında <bilgi> almak istiyorum.",
      },
    });
    expect(lastMail()).toMatchSnapshot();
  });

  it("contact message, admin, empty fields", async () => {
    await sendContactMessageAdminEmail({ message: {} });
    expect(lastMail()).toMatchSnapshot();
    sendMail.mockClear();
    await expect(sendContactMessageAdminEmail({ message: null })).resolves.toEqual({
      ok: false,
      skipped: true,
    });
  });

  it("maintenance announcement, enabled", async () => {
    await sendMaintenanceAnnouncementEmail({ user: { ...user, email: " Hesap@Example.com " }, enabled: true });
    expect(lastMail()).toMatchSnapshot();
  });

  it("maintenance announcement, disabled, no name", async () => {
    await sendMaintenanceAnnouncementEmail({ user: { id: "u2", email: "x@example.com" }, enabled: false });
    expect(lastMail()).toMatchSnapshot();
    sendMail.mockClear();
    await expect(sendMaintenanceAnnouncementEmail({ user: {}, enabled: true })).resolves.toEqual({
      ok: false,
      skipped: true,
    });
  });
});
