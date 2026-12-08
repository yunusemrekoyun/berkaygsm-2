import { describe, expect, it } from "vitest";
import {
  LEGAL_DOCUMENT_KEYS,
  LEGAL_DOCUMENT_VERSION,
  buildDistanceSalesContract,
  buildLegalDocument,
  buildPreInformationForm,
  legalContextFromOrder,
  legalDocumentToText,
  normaliseLegalContext,
  resolveLegalDocumentVersion,
  signedInLegalBuyer,
} from "./documents.js";
import { SELLER_INFO, getSellerInfoRows } from "./seller.js";

const cartContext = {
  buyer: {
    fullName: "Ayşe Yılmaz",
    email: "ayse@example.com",
    phone: "+905321234567",
    address: "Atatürk Cad. No: 5, Merkez / Kütahya, Türkiye",
  },
  items: [
    {
      name: "Şeffaf Silikon Kılıf",
      variant: { color: "Siyah", size: null, attribute: "iPhone 15" },
      qty: 2,
      unitPrice: 149.9,
    },
    { name: "Hızlı Şarj Adaptörü", qty: 1, unitPrice: 399 },
  ],
  subtotal: 698.8,
  discountTotal: 50,
  shippingFee: 59.9,
  shippingName: "MNG Kargo",
  total: 708.7,
};

function textOf(doc) {
  return legalDocumentToText(doc);
}

describe("seller info", () => {
  it("has the legal seller details and no ETBİS row while unset", () => {
    const rows = Object.fromEntries(getSellerInfoRows());
    expect(rows["Satıcı"]).toBe("Yücel Aydın (CepLife)");
    expect(rows["Vergi dairesi"]).toBe("Çinili Vergi Dairesi");
    expect(rows["Vergi kimlik no"]).toBe("1150389183");
    expect(rows["Adres"]).toBe("Cemalettin Mah. Adnan Menderes Blv. No: 57 Merkez / Kütahya");
    expect(rows["E-posta"]).toBe(SELLER_INFO.email);
    expect(SELLER_INFO.etbisNumber).toBeNull();
    expect(rows).not.toHaveProperty("ETBİS kayıt no");
  });

  it("shows the ETBİS number once it is set", () => {
    const rows = Object.fromEntries(
      getSellerInfoRows({ ...SELLER_INFO, etbisNumber: "1234567890" })
    );
    expect(rows["ETBİS kayıt no"]).toBe("1234567890");
  });
});

describe.each([
  ["pre-information form", buildPreInformationForm, "Ön Bilgilendirme Formu"],
  ["distance sales contract", buildDistanceSalesContract, "Mesafeli Satış Sözleşmesi"],
])("%s", (_label, build, title) => {
  it("is filled with seller, buyer, items and totals", () => {
    const doc = build(cartContext);
    const text = textOf(doc);

    expect(doc.title).toBe(title);
    expect(doc.version).toBe(LEGAL_DOCUMENT_VERSION);
    expect(doc.isGeneric).toBe(false);

    expect(text).toContain("Yücel Aydın (CepLife)");
    expect(text).toContain("1150389183");
    expect(text).toContain("Çinili Vergi Dairesi");
    expect(text).not.toMatch(/Berkay/i);

    expect(text).toContain("Ayşe Yılmaz");
    expect(text).toContain("ayse@example.com");
    expect(text).toContain("Atatürk Cad. No: 5, Merkez / Kütahya, Türkiye");

    expect(text).toContain("Şeffaf Silikon Kılıf (Siyah / iPhone 15) | 2");
    expect(text).toMatch(/Şeffaf Silikon Kılıf.*149,90.*299,80/);
    expect(text).toContain("Hızlı Şarj Adaptörü | 1");
    expect(text).toMatch(/İndirimler: -.*50,00/);
    expect(text).toMatch(/Kargo \(MNG Kargo\): .*59,90/);
    expect(text).toMatch(/Toplam \(KDV dahil\): .*708,70/);

    expect(text).toContain("14 (on dört) gün");
    expect(text).toContain("Tüketici Hakem Heyeti");
    expect(text).toContain("Paynet");
  });

  it("renders a generic template without buyer or items", () => {
    const doc = build();
    const text = textOf(doc);
    expect(doc.isGeneric).toBe(true);
    expect(text).toContain("Yücel Aydın (CepLife)");
    expect(text).toContain("Sipariş sırasında Alıcı tarafından beyan edilen ad soyad");
    expect(text).toContain("ödeme sayfasında Alıcı'ya gösterilir");
    expect(text).not.toContain("Toplam (KDV dahil)");
  });
});

describe("generic product clause", () => {
  it("names the document it belongs to", () => {
    expect(textOf(buildPreInformationForm())).toContain("bu formun ayrılmaz parçasıdır");
    const contract = textOf(buildDistanceSalesContract());
    expect(contract).toContain("bu sözleşmenin ayrılmaz parçasıdır");
    expect(contract).not.toContain("bu formun");
  });
});

describe("legalContextFromOrder", () => {
  const order = {
    orderNumber: "AYY-20261208-ABCDEF",
    createdAt: "2026-12-08T10:00:00.000Z",
    customer: { fullName: "Mehmet Demir", email: "mehmet@example.com" },
    address: {
      fullName: "Mehmet Demir",
      phone: "+905551112233",
      city: "Kütahya",
      district: "Merkez",
      addressLine: "Cumhuriyet Mah. 12. Sok. No: 4",
      country: "Türkiye",
    },
    items: [
      { name: "Ekran Koruyucu", qty: 3, unitPrice: 100, variant: { attribute: "Galaxy S24" } },
    ],
    subtotal: 300,
    shipping: 0,
    shippingName: "Standart Kargo",
    total: 270,
    pricing: { baseSubtotal: 300, couponDiscountAmount: 30 },
    legalConsent: { accepted: true, version: LEGAL_DOCUMENT_VERSION },
  };

  it("builds the filled contract from an order", () => {
    const doc = buildLegalDocument(
      LEGAL_DOCUMENT_KEYS.distanceSales,
      legalContextFromOrder(order),
      { version: order.legalConsent.version }
    );
    const text = textOf(doc);
    expect(text).toContain("Sipariş no: AYY-20261208-ABCDEF");
    expect(text).toContain("Sipariş tarihi: 8 Aralık 2026");
    expect(text).toContain("Mehmet Demir");
    expect(text).toContain("Cumhuriyet Mah. 12. Sok. No: 4, Merkez / Kütahya, Türkiye");
    expect(text).toMatch(/Ekran Koruyucu \(Galaxy S24\) \| 3 \| .*100,00 \| .*300,00/);
    expect(text).toMatch(/İndirimler: -.*30,00/);
    expect(text).toContain("Kargo (Standart Kargo): Ücretsiz");
    expect(text).toContain("Bu siparişte kargo ücretsizdir.");
    expect(text).toMatch(/Toplam \(KDV dahil\): .*270,00/);
  });

  it("uses the stored subtotal and line totals so the rows match the charged total", () => {
    const ctx = legalContextFromOrder({
      ...order,
      items: [
        {
          name: "Kılıf",
          qty: 3,
          unitPrice: 92.91,
          pricing: { baseUnitPrice: 99.9, standard: null, stacked: { amount: 20.98 } },
        },
      ],
      subtotal: 278.72,
      total: 278.72,
      pricing: {},
    });
    expect(ctx.items[0].lineTotal).toBe(278.72);
    expect(ctx.subtotal).toBe(278.72);
    expect(ctx.total).toBe(278.72);
  });

  it("falls back to the current version when the order has none", () => {
    expect(resolveLegalDocumentVersion(undefined)).toBe(LEGAL_DOCUMENT_VERSION);
    expect(resolveLegalDocumentVersion("1999-01-v0")).toBe(LEGAL_DOCUMENT_VERSION);
    const doc = buildLegalDocument(
      LEGAL_DOCUMENT_KEYS.preInformation,
      legalContextFromOrder({ ...order, legalConsent: undefined })
    );
    expect(doc.version).toBe(LEGAL_DOCUMENT_VERSION);
  });

  it("keeps the rows, subtotal and total consistent when lines are discounted", () => {
    // 2 x 100 TL listed, 10% standard discount -> 90 TL rows; then a 20 TL coupon.
    const ctx = legalContextFromOrder({
      ...order,
      items: [
        { name: "Kılıf", qty: 2, unitPrice: 90, originalUnitPrice: 100 },
        { name: "Kablo", qty: 1, unitPrice: 45, originalUnitPrice: 50 },
      ],
      subtotal: 225,
      shipping: 0,
      total: 205,
      pricing: {
        baseSubtotal: 250,
        standardDiscountAmount: 25,
        stackedDiscountAmount: 0,
        couponDiscountAmount: 20,
      },
    });
    const rowsTotal = ctx.items.reduce((sum, item) => sum + item.lineTotal, 0);
    expect(ctx.subtotal).toBe(rowsTotal);
    expect(ctx.subtotal).toBe(225);
    expect(ctx.discountTotal).toBe(20);
    expect(ctx.subtotal - ctx.discountTotal + ctx.shippingFee).toBe(ctx.total);
  });

  it("throws for unknown document keys", () => {
    expect(() => buildLegalDocument("bilinmeyen")).toThrow();
  });
});

describe("normaliseLegalContext", () => {
  it("computes line totals and total when not given", () => {
    const ctx = normaliseLegalContext({
      items: [{ name: "Kablo", qty: 2, unitPrice: 50 }],
      shippingFee: 20,
    });
    expect(ctx.items[0].lineTotal).toBe(100);
    expect(ctx.subtotal).toBe(100);
    expect(ctx.total).toBe(120);
  });
});

describe("signed-in buyer at checkout", () => {
  it("names the same buyer as the stored order when the address recipient differs", () => {
    const user = { firstName: "Mehmet", lastName: "Kaya", email: "mehmet@example.com" };
    const address = {
      fullName: "Ayşe Kaya",
      phone: "05321234567",
      city: "Kütahya",
      district: "Merkez",
      addressLine: "Atatürk Cd. 1",
    };
    const checkout = normaliseLegalContext({ buyer: signedInLegalBuyer({ user, address }) });
    // paynetController.loadCustomer stores the account name as the customer.
    const stored = legalContextFromOrder({
      customer: { fullName: "Mehmet Kaya", email: "mehmet@example.com" },
      address,
      items: [],
    });
    expect(checkout.buyer.fullName).toBe("Mehmet Kaya");
    expect(checkout.buyer.fullName).toBe(stored.buyer.fullName);
    expect(checkout.buyer.address).toBe(stored.buyer.address);
    expect(checkout.buyer.phone).toBe(stored.buyer.phone);
  });

  it("falls back to the address name when the account has none", () => {
    expect(signedInLegalBuyer({ user: {}, address: { fullName: "Ayşe Kaya" } }).fullName).toBe("Ayşe Kaya");
  });
});

describe("delivery liability wording", () => {
  it("keeps the seller liable until delivery to the buyer or a person they name", () => {
    for (const ctx of [cartContext, { ...cartContext, shippingFee: 0 }]) {
      for (const doc of [buildPreInformationForm(ctx), buildDistanceSalesContract(ctx)]) {
        const body = textOf(doc);
        expect(body).not.toContain("Alıcı dışında bir kişiye");
        expect(body).toContain("Alıcı'nın belirttiği üçüncü kişiye teslim edilinceye kadar");
      }
    }
  });
});

describe("returns wording", () => {
  it("leaves return details to the store's own Kargo & İade page", () => {
    for (const build of [buildPreInformationForm, buildDistanceSalesContract]) {
      const text = textOf(build());
      expect(text).toContain("www.ceplife.com/shipping-returns");
      expect(text).not.toMatch(/iade kargo bedeli/i);
    }
  });
});

describe("variant colors", () => {
  it("prints the color name instead of a hex code", () => {
    const ctx = normaliseLegalContext({
      items: [
        {
          name: "Type-C Kablo",
          variant: { color: "#FFFFFF", size: null, attribute: null },
          qty: 1,
          unitPrice: 100,
        },
      ],
    });
    expect(ctx.items[0].variant).toBe("Beyaz");
  });
});
