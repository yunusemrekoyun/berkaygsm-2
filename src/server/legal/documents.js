// Ön Bilgilendirme Formu ve Mesafeli Satış Sözleşmesi şablonları.
// Saf fonksiyonlardır: sunucuda (sipariş kaydı, e-posta) ve istemcide
// (ödeme sayfası, sipariş detayı, genel sayfalar) aynı metni üretir.
// Metinde değişiklik yapıldığında LEGAL_DOCUMENT_VERSION artırılmalıdır;
// siparişte saklanan sürüm, müşterinin onayladığı metni gösterir.
import { SELLER_INFO, getSellerInfoRows } from "./seller.js";
import { lineTotalFromPricing } from "../services/order/lineTotal.js";

export const LEGAL_DOCUMENT_VERSION = "2026-12-v1";

export const LEGAL_DOCUMENT_KEYS = Object.freeze({
  preInformation: "on-bilgilendirme-formu",
  distanceSales: "mesafeli-satis-sozlesmesi",
});

export const LEGAL_DOCUMENT_TITLES = Object.freeze({
  [LEGAL_DOCUMENT_KEYS.preInformation]: "Ön Bilgilendirme Formu",
  [LEGAL_DOCUMENT_KEYS.distanceSales]: "Mesafeli Satış Sözleşmesi",
});

// Siparişin kargoya teslim edilmesi için taahhüt edilen azami süre.
export const DISPATCH_BUSINESS_DAYS = 3;
export const CARRIER_NAME = "MNG Kargo";
export const WITHDRAWAL_DAYS = 14;

const PAYMENT_METHOD_TEXT =
  "Kredi kartı / banka kartı ile online ödeme (Paynet güvenli ödeme altyapısı)";

const PLACEHOLDER = {
  fullName: "Sipariş sırasında Alıcı tarafından beyan edilen ad soyad",
  address: "Sipariş sırasında Alıcı tarafından beyan edilen teslimat adresi",
  phone: "Sipariş sırasında Alıcı tarafından beyan edilen telefon numarası",
  email: "Sipariş sırasında Alıcı tarafından beyan edilen e-posta adresi",
};

function str(value) {
  return String(value ?? "").trim();
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function formatLegalMoney(value) {
  const amount = num(value);
  try {
    return new Intl.NumberFormat("tr-TR", {
      style: "currency",
      currency: "TRY",
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} TL`;
  }
}

function formatLegalDate(value) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("tr-TR", {
      dateStyle: "long",
      timeZone: "Europe/Istanbul",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function variantText(variant) {
  if (!variant) return "";
  if (typeof variant === "string") return str(variant);
  return [variant.color, variant.size, variant.attribute]
    .map(str)
    .filter(Boolean)
    .join(" / ");
}

/**
 * Sözleşmeleri dolduracak veriyi tek biçime getirir.
 * Alıcı veya ürün bilgisi verilmezse genel (boş) şablon üretilir.
 *
 * @param {object} [input]
 * @param {{fullName?:string,email?:string,phone?:string,address?:string}} [input.buyer]
 * @param {Array<{name:string,variant?:object|string,qty:number,unitPrice:number,lineTotal?:number}>} [input.items]
 * @param {number} [input.subtotal]
 * @param {number} [input.discountTotal]
 * @param {number} [input.shippingFee]
 * @param {string} [input.shippingName]
 * @param {number} [input.total]
 * @param {string} [input.orderNumber]
 * @param {Date|string} [input.date]
 */
export function normaliseLegalContext(input = {}) {
  const buyerIn = input?.buyer || null;
  const buyer = buyerIn
    ? {
        fullName: str(buyerIn.fullName),
        email: str(buyerIn.email),
        phone: str(buyerIn.phone),
        address: str(buyerIn.address),
      }
    : null;

  const items = (Array.isArray(input?.items) ? input.items : [])
    .map((item) => {
      const qty = Math.max(1, Math.round(num(item?.qty) || 1));
      const unitPrice = num(item?.unitPrice);
      const lineTotal =
        item?.lineTotal != null && Number.isFinite(Number(item.lineTotal))
          ? Number(item.lineTotal)
          : unitPrice * qty;
      return {
        name: str(item?.name) || "Ürün",
        variant: variantText(item?.variant),
        qty,
        unitPrice,
        lineTotal,
      };
    });

  const itemsTotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const subtotal =
    input?.subtotal != null ? num(input.subtotal) : itemsTotal;
  const discountTotal = Math.max(0, num(input?.discountTotal));
  const shippingFee = Math.max(0, num(input?.shippingFee));
  const total =
    input?.total != null
      ? num(input.total)
      : Math.max(0, subtotal - discountTotal + shippingFee);

  return {
    seller: SELLER_INFO,
    buyer,
    items,
    subtotal,
    discountTotal,
    shippingFee,
    shippingName: str(input?.shippingName) || "Kargo",
    total,
    orderNumber: str(input?.orderNumber),
    dateLabel: formatLegalDate(input?.date),
    isGeneric: !buyer && items.length === 0,
  };
}

/**
 * Ödeme sayfasında giriş yapmış alıcı: sunucudaki gibi (paynetController
 * loadCustomer) alıcı hesap sahibidir, adres yalnızca teslimat adresidir.
 * Hesapta ad yoksa adresteki ad kullanılır.
 */
export function signedInLegalBuyer({ user, address } = {}) {
  const accountName = `${str(user?.firstName)} ${str(user?.lastName)}`.trim();
  const addr = address || {};
  return {
    fullName: accountName || addr.fullName,
    email: user?.email,
    phone: addr.phone || user?.phone,
    address: formatAddressLine({
      ...addr,
      addressLine:
        addr.addressLine ||
        `${addr.addressLine1 || ""} ${addr.addressLine2 || ""}`.trim(),
    }),
  };
}

/**
 * Sipariş kaydından (API'nin döndürdüğü order nesnesi) sözleşme verisi üretir.
 */
export function legalContextFromOrder(order) {
  if (!order) return normaliseLegalContext();
  const address = order.address || {};
  const customer = order.customer || {};
  const pricing = order.pricing || {};
  // item.unitPrice is already net of standard/stacked discounts, so the
  // subtotal is the sum of the rows and only the coupon is a separate discount.
  const discountTotal = num(pricing.couponDiscountAmount);

  return normaliseLegalContext({
    buyer: {
      fullName: customer.fullName || address.fullName,
      email: customer.email,
      phone: address.phone || customer.phone,
      address: formatAddressLine(address),
    },
    items: (order.items || []).map((item) => ({
      name: item?.name,
      variant: item?.variant,
      qty: item?.qty,
      unitPrice: item?.unitPrice,
      lineTotal: lineTotalFromPricing(item),
    })),
    subtotal: order.subtotal,
    discountTotal,
    shippingFee: order.shipping,
    shippingName: order.shippingName,
    total: order.total,
    orderNumber: order.orderNumber,
    date: order.createdAt,
  });
}

/** Adres anlık görüntüsünü tek satırlık metne çevirir. */
export function formatAddressLine(address) {
  if (!address) return "";
  const district = str(address.district);
  const city = str(address.city);
  const place = [district, city].filter(Boolean).join(" / ");
  return [str(address.addressLine), place, str(address.postalCode), str(address.country)]
    .filter(Boolean)
    .join(", ");
}

/* ---------------------------------------------------------------------- */
/* Ortak bölümler                                                          */
/* ---------------------------------------------------------------------- */

function text(value) {
  return { type: "text", text: value };
}

function list(items) {
  return { type: "list", items };
}

function fields(rows) {
  return { type: "fields", rows };
}

function buyerRows(ctx) {
  const b = ctx.buyer || {};
  return [
    ["Ad soyad", b.fullName || PLACEHOLDER.fullName],
    ["Teslimat adresi", b.address || PLACEHOLDER.address],
    ["Telefon", b.phone || PLACEHOLDER.phone],
    ["E-posta", b.email || PLACEHOLDER.email],
  ];
}

// `selfName` names the document the summary belongs to ("bu formun" in the
// pre-information form, "bu sözleşmenin" in the contract).
function productBlocks(ctx, selfName = "bu formun") {
  if (!ctx.items.length) {
    return [
      text(
        `Sözleşme konusu ürünlerin adı, varyantı (renk, model vb.), adedi, KDV dahil birim ve toplam satış fiyatı, kargo bedeli ve ödenecek toplam tutar, sipariş onayından önce ödeme sayfasında Alıcı'ya gösterilir ve ${selfName} ayrılmaz parçasıdır.`
      ),
      text("Tüm fiyatlara KDV dahildir."),
    ];
  }

  const totals = [["Ara toplam", formatLegalMoney(ctx.subtotal)]];
  if (ctx.discountTotal > 0) {
    totals.push(["İndirimler", `-${formatLegalMoney(ctx.discountTotal)}`]);
  }
  totals.push([
    `Kargo (${ctx.shippingName})`,
    ctx.shippingFee > 0 ? formatLegalMoney(ctx.shippingFee) : "Ücretsiz",
  ]);
  totals.push(["Toplam (KDV dahil)", formatLegalMoney(ctx.total)]);

  return [
    {
      type: "items",
      columns: ["Ürün", "Adet", "Birim fiyat (KDV dahil)", "Tutar"],
      rows: ctx.items.map((item) => [
        item.variant ? `${item.name} (${item.variant})` : item.name,
        String(item.qty),
        formatLegalMoney(item.unitPrice),
        formatLegalMoney(item.lineTotal),
      ]),
      totals,
    },
    text("Tüm fiyatlara KDV dahildir."),
  ];
}

function paymentBlocks() {
  return [
    fields([["Ödeme şekli", PAYMENT_METHOD_TEXT]]),
    text(
      "Kart bilgileri Satıcı tarafından görülmez ve saklanmaz; ödeme, lisanslı ödeme kuruluşunun güvenli sayfasında alınır. Taksitli ödemelerde uygulanacak vade farkı ve taksit koşulları ödeme sayfasında ayrıca gösterilir."
    ),
  ];
}

function deliveryBlocks(ctx) {
  return [
    text(
      `Ürünler, siparişin onaylanmasından itibaren en geç ${DISPATCH_BUSINESS_DAYS} iş günü içinde kargoya teslim edilir ve ${CARRIER_NAME} aracılığıyla Alıcı'nın bildirdiği teslimat adresine gönderilir. Teslimat süresi hiçbir durumda siparişten itibaren yasal azami süre olan 30 günü aşamaz.`
    ),
    text(
      ctx.items.length && ctx.shippingFee <= 0
        ? "Bu siparişte kargo ücretsizdir. Teslimat adresinde Alıcı dışında bir kişiye yapılan teslimattan Satıcı sorumlu tutulamaz."
        : "Kargo bedeli sipariş özetinde ayrıca gösterilir ve ödenecek toplam tutara dahildir. Teslimat adresinde Alıcı dışında bir kişiye yapılan teslimattan Satıcı sorumlu tutulamaz."
    ),
  ];
}

function withdrawalBlocks() {
  return [
    text(
      `Alıcı, ürünün kendisine veya gösterdiği kişiye teslim edildiği günden itibaren ${WITHDRAWAL_DAYS} (on dört) gün içinde herhangi bir gerekçe göstermeksizin ve cezai şart ödemeksizin sözleşmeden cayma hakkına sahiptir. Birden fazla ürünün ayrı ayrı teslim edildiği siparişlerde bu süre son ürünün teslim tarihinden itibaren başlar.`
    ),
    text(
      `Cayma hakkını kullanmak için süre dolmadan önce ${SELLER_INFO.email} adresine e-posta göndermek veya ${SELLER_INFO.phone} numarasından Satıcı'ya ulaşmak yeterlidir. Bildirimde sipariş numarası ile ad soyad bilgisinin yer alması süreci hızlandırır.`
    ),
  ];
}

function withdrawalExceptionBlocks() {
  return [
    text(
      "Mesafeli Sözleşmeler Yönetmeliği'nin 15. maddesi uyarınca aşağıdaki ürünlerde cayma hakkı kullanılamaz:"
    ),
    list([
      "Alıcı'nın istekleri veya kişisel ihtiyaçları doğrultusunda hazırlanan, kişiye özel üretilen ürünler (örneğin kişiye özel baskılı kılıflar),",
      "Teslimden sonra ambalajı, bandı, mührü veya paketi açılmış olup iadesi sağlık ve hijyen açısından uygun olmayan ürünler,",
      "Teslimden sonra başka ürünlerle karışan ve doğası gereği ayrıştırılması mümkün olmayan ürünler,",
      "Koruyucu ambalajı açılmış yazılım, dijital içerik ve bilgisayar sarf malzemeleri,",
      "Elektronik ortamda anında ifa edilen hizmetler ve anında teslim edilen gayrimaddi ürünler,",
      "Çabuk bozulabilen veya son kullanma tarihi geçebilecek ürünler.",
    ]),
  ];
}

function returnBlocks() {
  return [
    text(
      `Cayma bildiriminden sonra Alıcı, ürünü en geç 10 (on) gün içinde faturası ve varsa aksesuarlarıyla birlikte Satıcı'ya geri gönderir. İade gönderimi Satıcı'nın bildireceği iade kodu ile ${CARRIER_NAME} üzerinden yapıldığında iade kargo bedeli Satıcı'ya aittir.`
    ),
    text(
      `Satıcı, cayma bildiriminin kendisine ulaştığı tarihten itibaren en geç ${WITHDRAWAL_DAYS} gün içinde, varsa teslimat masrafları da dahil olmak üzere tahsil edilen tüm bedeli, ödemenin yapıldığı kart veya ödeme aracına tek seferde ve masrafsız olarak iade eder. Bedelin kart hesabına yansıma süresi bankaya göre değişebilir.`
    ),
    text(
      "Ürünün olağan kullanımı dışında kullanılmasından kaynaklanan değer kaybından Alıcı sorumludur. Ürünün işleyişini, teknik özelliklerini ve kullanım talimatlarına uygun olup olmadığını anlamak için yapılan makul incelemeler değer kaybı sayılmaz."
    ),
  ];
}

function complaintBlocks() {
  return [
    text(
      `Şikâyet ve talepler için ${SELLER_INFO.email} adresine veya ${SELLER_INFO.phone} numarasına başvurulabilir.`
    ),
    text(
      "Alıcı, uyuşmazlık hâlinde Ticaret Bakanlığı'nca her yıl ilan edilen parasal sınırlar içinde, mal veya hizmeti satın aldığı ya da ikametgâhının bulunduğu yerdeki Tüketici Hakem Heyeti'ne, bu sınırların üzerindeki uyuşmazlıklarda ise Tüketici Mahkemesi'ne başvurabilir. Tüketici Hakem Heyeti başvuruları e-Devlet üzerinden (Tüketici Bilgi Sistemi – TÜBİS) de yapılabilir."
    ),
  ];
}

function sellerBlocks() {
  return [fields(getSellerInfoRows())];
}

function metaRows(ctx) {
  const rows = [];
  if (ctx.orderNumber) rows.push(["Sipariş no", ctx.orderNumber]);
  if (ctx.dateLabel) rows.push(["Sipariş tarihi", ctx.dateLabel]);
  return rows;
}

/* ---------------------------------------------------------------------- */
/* Belgeler                                                                */
/* ---------------------------------------------------------------------- */

/**
 * Ön Bilgilendirme Formu.
 * @param {object} [input] normaliseLegalContext girdisi; boşsa genel şablon
 */
export function buildPreInformationForm(input) {
  const ctx = input?.seller ? input : normaliseLegalContext(input);
  const meta = metaRows(ctx);

  return {
    key: LEGAL_DOCUMENT_KEYS.preInformation,
    title: LEGAL_DOCUMENT_TITLES[LEGAL_DOCUMENT_KEYS.preInformation],
    version: LEGAL_DOCUMENT_VERSION,
    isGeneric: ctx.isGeneric,
    intro:
      "Bu form, 6502 sayılı Tüketicinin Korunması Hakkında Kanun ve Mesafeli Sözleşmeler Yönetmeliği uyarınca, Alıcı'nın siparişi onaylamasından ve ödeme yükümlülüğü altına girmesinden önce bilgilendirilmesi amacıyla hazırlanmıştır.",
    sections: [
      ...(meta.length ? [{ heading: "Sipariş", blocks: [fields(meta)] }] : []),
      { heading: "1. Satıcı bilgileri", blocks: sellerBlocks() },
      { heading: "2. Alıcı bilgileri", blocks: [fields(buyerRows(ctx))] },
      {
        heading: "3. Ürünler ve fiyat bilgisi",
        blocks: productBlocks(ctx),
      },
      { heading: "4. Ödeme", blocks: paymentBlocks() },
      { heading: "5. Teslimat", blocks: deliveryBlocks(ctx) },
      { heading: "6. Cayma hakkı", blocks: withdrawalBlocks() },
      {
        heading: "7. Cayma hakkının kullanılamayacağı durumlar",
        blocks: withdrawalExceptionBlocks(),
      },
      { heading: "8. İade süreci", blocks: returnBlocks() },
      { heading: "9. Şikâyet ve başvuru yolları", blocks: complaintBlocks() },
      {
        heading: "10. Onay",
        blocks: [
          text(
            "Alıcı, ödeme sayfasındaki onay kutusunu işaretleyerek bu formu okuduğunu, Satıcı bilgileri, ürünlerin temel nitelikleri, KDV dahil satış fiyatı, ödeme ve teslimat koşulları ile cayma hakkı konusunda bilgilendirildiğini elektronik ortamda kabul eder."
          ),
        ],
      },
    ],
  };
}

/**
 * Mesafeli Satış Sözleşmesi.
 * @param {object} [input] normaliseLegalContext girdisi; boşsa genel şablon
 */
export function buildDistanceSalesContract(input) {
  const ctx = input?.seller ? input : normaliseLegalContext(input);
  const meta = metaRows(ctx);

  return {
    key: LEGAL_DOCUMENT_KEYS.distanceSales,
    title: LEGAL_DOCUMENT_TITLES[LEGAL_DOCUMENT_KEYS.distanceSales],
    version: LEGAL_DOCUMENT_VERSION,
    isGeneric: ctx.isGeneric,
    intro: `Bu sözleşme, aşağıda bilgileri yer alan Satıcı ile Alıcı arasında, ${SELLER_INFO.website} internet sitesi üzerinden elektronik ortamda kurulmuştur.`,
    sections: [
      ...(meta.length ? [{ heading: "Sipariş", blocks: [fields(meta)] }] : []),
      {
        heading: "Madde 1 – Taraflar",
        blocks: [
          text("1.1. Satıcı"),
          ...sellerBlocks(),
          text("1.2. Alıcı"),
          fields(buyerRows(ctx)),
        ],
      },
      {
        heading: "Madde 2 – Konu",
        blocks: [
          text(
            "Bu sözleşmenin konusu, Alıcı'nın Satıcı'ya ait internet sitesi üzerinden elektronik ortamda sipariş verdiği, aşağıda nitelikleri ve satış fiyatı belirtilen ürünlerin satışı ve teslimi ile ilgili olarak 6502 sayılı Tüketicinin Korunması Hakkında Kanun ve Mesafeli Sözleşmeler Yönetmeliği hükümleri gereğince tarafların hak ve yükümlülüklerinin belirlenmesidir."
          ),
        ],
      },
      {
        heading: "Madde 3 – Sözleşme konusu ürünler ve ödeme",
        blocks: [...productBlocks(ctx, "bu sözleşmenin"), ...paymentBlocks()],
      },
      {
        heading: "Madde 4 – Genel hükümler",
        blocks: [
          list([
            "Alıcı, sözleşme konusu ürünlerin temel nitelikleri, satış fiyatı, ödeme şekli ve teslimata ilişkin Ön Bilgilendirme Formu'nu okuyup bilgi sahibi olduğunu ve elektronik ortamda onay verdiğini kabul eder.",
            "Satıcı, ürünü sağlam, eksiksiz, siparişte belirtilen niteliklere uygun ve varsa garanti belgesi ile kullanım kılavuzu ile birlikte teslim etmekle yükümlüdür.",
            "Satıcı, sipariş konusu ürünün temininin imkânsızlaştığı durumlarda bunu öğrendiği tarihten itibaren 3 gün içinde Alıcı'ya bildirir ve tahsil edilen tüm bedeli en geç 14 gün içinde iade eder.",
            "Ödemenin herhangi bir nedenle gerçekleşmemesi veya banka tarafından iptal edilmesi hâlinde Satıcı'nın ürünü teslim yükümlülüğü sona erer.",
            "Satıcı, sipariş tutarı için Alıcı adına fatura düzenler ve faturayı elektronik ortamda iletir.",
          ]),
        ],
      },
      { heading: "Madde 5 – Teslimat", blocks: deliveryBlocks(ctx) },
      { heading: "Madde 6 – Cayma hakkı", blocks: withdrawalBlocks() },
      {
        heading: "Madde 7 – Cayma hakkının istisnaları",
        blocks: withdrawalExceptionBlocks(),
      },
      {
        heading: "Madde 8 – İade ve bedel iadesi",
        blocks: returnBlocks(),
      },
      {
        heading: "Madde 9 – Ayıplı ürün",
        blocks: [
          text(
            "Teslim edilen ürünün ayıplı olması hâlinde Alıcı, 6502 sayılı Kanun'un 11. maddesi uyarınca sözleşmeden dönme, ayıp oranında bedel indirimi isteme, ücretsiz onarım isteme veya ayıpsız misli ile değişim isteme haklarından birini kullanabilir. Ayıplı ürünün iade kargo bedeli Satıcı'ya aittir."
          ),
        ],
      },
      {
        heading: "Madde 10 – Kişisel veriler",
        blocks: [
          text(
            "Alıcı'nın kişisel verileri, siparişin alınması, teslimi ve faturalandırılması amacıyla 6698 sayılı Kişisel Verilerin Korunması Kanunu'na uygun olarak işlenir. Ayrıntılı bilgi sitedeki Gizlilik Politikası'nda yer alır."
          ),
        ],
      },
      {
        heading: "Madde 11 – Uyuşmazlıkların çözümü",
        blocks: complaintBlocks(),
      },
      {
        heading: "Madde 12 – Yürürlük",
        blocks: [
          text(
            "Alıcı, ödeme sayfasındaki onay kutusunu işaretleyip siparişi tamamladığında bu sözleşmenin tüm koşullarını kabul etmiş sayılır. Sözleşme, siparişin onaylandığı anda yürürlüğe girer; onaylanan sürüm sipariş kaydı ile birlikte saklanır ve Alıcı'nın talebi hâlinde kendisine iletilir."
          ),
        ],
      },
    ],
  };
}

/**
 * Belge anahtarına göre ilgili belgeyi üretir.
 * @param {string} key LEGAL_DOCUMENT_KEYS değerlerinden biri
 * @param {object} [input]
 */
export function buildLegalDocument(key, input, { version } = {}) {
  const builders = LEGAL_TEMPLATES[resolveLegalDocumentVersion(version)];
  const build = builders[key];
  if (!build) throw new Error(`Bilinmeyen belge: ${key}`);
  return build(input);
}

// Yayınlanmış her şablon sürümü burada tutulur. Metin değiştiğinde eski
// sürümün oluşturucuları silinmez; yeni sürüm eklenir ve
// LEGAL_DOCUMENT_VERSION güncellenir. Böylece eski siparişler onaylanan
// metinle gösterilir.
const LEGAL_TEMPLATES = {
  [LEGAL_DOCUMENT_VERSION]: {
    [LEGAL_DOCUMENT_KEYS.preInformation]: buildPreInformationForm,
    [LEGAL_DOCUMENT_KEYS.distanceSales]: buildDistanceSalesContract,
  },
};

/**
 * Siparişte saklanan sürüm bilinen bir şablonsa onu, değilse (alan yoksa
 * veya tanınmıyorsa) güncel sürümü döner.
 * @param {unknown} version
 * @returns {string}
 */
export function resolveLegalDocumentVersion(version) {
  const value = String(version ?? "").trim();
  return value && Object.prototype.hasOwnProperty.call(LEGAL_TEMPLATES, value)
    ? value
    : LEGAL_DOCUMENT_VERSION;
}

/**
 * Belgeyi düz metne çevirir (e-posta, kayıt ve testler için).
 */
export function legalDocumentToText(doc) {
  const out = [doc.title, `Sürüm: ${doc.version}`, "", doc.intro, ""];
  for (const section of doc.sections) {
    out.push(section.heading);
    for (const block of section.blocks) {
      if (block.type === "text") out.push(block.text);
      else if (block.type === "list") block.items.forEach((item) => out.push(`- ${item}`));
      else if (block.type === "fields")
        block.rows.forEach(([label, value]) => out.push(`${label}: ${value}`));
      else if (block.type === "items") {
        out.push(block.columns.join(" | "));
        block.rows.forEach((row) => out.push(row.join(" | ")));
        block.totals.forEach(([label, value]) => out.push(`${label}: ${value}`));
      }
    }
    out.push("");
  }
  return out.join("\n").trim();
}
