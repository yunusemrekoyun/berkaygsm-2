import mongoose from "mongoose";

const SetSelectionSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    color: { type: String, default: null },
    size: { type: String, default: null },
    attribute: { type: String, default: null },
    qtyInSet: { type: Number, min: 1, default: 1 },
  },
  { _id: false }
);

const VariantSnapshotSchema = new mongoose.Schema(
  {
    color: { type: String, default: null },
    size: { type: String, default: null },
    attribute: { type: String, default: null },
  },
  { _id: false }
);

const OrderItemStandardDiscountSchema = new mongoose.Schema(
  {
    discountId: { type: mongoose.Schema.Types.ObjectId, ref: "Discount", default: null },
    name: { type: String, default: "" },
    percentage: { type: Number, default: 0 },
    amount: { type: Number, default: 0 },
    removedBy: {
      type: String,
      enum: ["stacked", "coupon", null],
      default: null,
    },
  },
  { _id: false }
);

const OrderItemStackedDiscountSchema = new mongoose.Schema(
  {
    stackedDiscountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "StackedDiscount",
      default: null,
    },
    percentage: { type: Number, default: 0 },
    quantity: { type: Number, default: 0 },
    amount: { type: Number, default: 0 },
    disabledByCoupon: { type: Boolean, default: false },
  },
  { _id: false }
);

const OrderItemCouponDiscountSchema = new mongoose.Schema(
  {
    code: { type: String, default: null },
    percentage: { type: Number, default: 0 },
    amount: { type: Number, default: 0 },
  },
  { _id: false }
);

const OrderItemPricingSchema = new mongoose.Schema(
  {
    baseUnitPrice: { type: Number, default: 0 },
    standard: { type: OrderItemStandardDiscountSchema, default: null },
    stacked: { type: OrderItemStackedDiscountSchema, default: null },
    coupon: { type: OrderItemCouponDiscountSchema, default: null },
  },
  { _id: false }
);

const OrderStockUsageSchema = new mongoose.Schema(
  {
    stockItemId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "StockItem",
      default: null,
    },
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    color: { type: String, default: null },
    size: { type: String, default: null },
    attribute: { type: String, default: null },
    qty: { type: Number, min: 1, default: 1 },
    source: {
      type: String,
      enum: ["product", "set_selection"],
      default: "product",
    },
    sku: { type: String, default: "" },
    previousQtyOnHand: { type: Number, default: null },
    remainingQtyOnHand: { type: Number, default: null },
    productName: { type: String, default: "" },
    image: { type: String, default: "" },
  },
  { _id: false }
);

const OrderItemSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ["product", "set"], required: true }, // ürün mü set mi
    ref: { type: mongoose.Schema.Types.ObjectId, required: true }, // Product|Set _id
    name: { type: String, required: true }, // isim snapshot
    unitPrice: { type: Number, required: true }, // fiyat snapshot
    originalUnitPrice: { type: Number, default: 0 },
    qty: { type: Number, min: 1, default: 1 },
    image: { type: String, default: "" }, // küçük görsel (opsiyonel)
    variant: { type: VariantSnapshotSchema, default: null },
    pricing: { type: OrderItemPricingSchema, default: null },
    // sadece kind === 'set' için anlamlı
    selections: { type: [SetSelectionSchema], default: [] },
  },
  { _id: false }
);

const AddressSnapshotSchema = new mongoose.Schema(
  {
    fullName: String,
    phone: String,
    country: String,
    city: String,
    district: String,
    postalCode: String,
    addressLine: String,
  },
  { _id: false }
);

const CustomerSnapshotSchema = new mongoose.Schema(
  {
    fullName: { type: String, default: "" },
    email: { type: String, default: "" },
    phone: { type: String, default: "" },
    isGuest: { type: Boolean, default: false },
  },
  { _id: false }
);

const OrderInvoiceSchema = new mongoose.Schema(
  {
    identityNumber: { type: String, default: "11111111111" },
    type: { type: String, default: "Bireysel" },
    taxOffice: { type: String, default: "\u00c7inili" },
  },
  { _id: false }
);

const OrderInvoicePdfSchema = new mongoose.Schema(
  {
    storagePath: { type: String, default: "" },
    originalName: { type: String, default: "" },
    filename: { type: String, default: "invoice.pdf" },
    mimeType: { type: String, default: "application/pdf" },
    bytes: { type: Number, default: 0 },
    uploadedAt: { type: Date, default: null },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    // When the invoice was e-mailed to the customer (sent once per order).
    emailedAt: { type: Date, default: null },
  },
  { _id: false }
);

const PayerSchema = new mongoose.Schema(
  {
    email: { type: String, default: null },
    name: { type: String, default: null },
    providerPayerId: { type: String, default: null },
    countryCode: { type: String, default: null },
  },
  { _id: false }
);

const PaymentSchema = new mongoose.Schema(
  {
    method: { type: String, default: "online" }, // ödeme şekli
    provider: { type: String, default: null },
    txnId: { type: String, default: "" },
    processorOrderId: { type: String, default: "" },
    paidAt: { type: Date, default: null },
    status: {
      type: String,
      enum: ["pending", "success", "failed", "refunded"],
      default: "pending",
    },
    currency: { type: String, default: null },
    amount: { type: Number, default: 0 },
    payer: { type: PayerSchema, default: null },
  },
  { _id: false }
);

const OrderStackedPricingSchema = new mongoose.Schema(
  {
    stackedDiscountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "StackedDiscount",
      default: null,
    },
    quantity: { type: Number, default: 0 },
    eligibleQuantity: { type: Number, default: 0 },
    percentage: { type: Number, default: 0 },
    eligibleSubtotal: { type: Number, default: 0 },
    discountAmount: { type: Number, default: 0 },
    allowCouponStacking: { type: Boolean, default: true },
    allowDiscountStacking: { type: Boolean, default: true },
    disabledByCoupon: { type: Boolean, default: false },
  },
  { _id: false }
);

const OrderPricingSchema = new mongoose.Schema(
  {
    baseSubtotal: { type: Number, default: 0 },
    standardDiscountAmount: { type: Number, default: 0 },
    stackedDiscountAmount: { type: Number, default: 0 },
    couponDiscountAmount: { type: Number, default: 0 },
    stacked: { type: OrderStackedPricingSchema, default: null },
  },
  { _id: false }
);

const OrderStockShortfallSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product", default: null },
    productName: { type: String, default: "" },
    color: { type: String, default: null },
    size: { type: String, default: null },
    attribute: { type: String, default: null },
    requested: { type: Number, default: 0 },
    deducted: { type: Number, default: 0 },
    missing: { type: Number, default: 0 },
  },
  { _id: false }
);

// Things the shop owner should look at on a paid order.
const OrderFlagsSchema = new mongoose.Schema(
  {
    stockShortfall: { type: [OrderStockShortfallSchema], default: [] },
    possibleDuplicatePayment: { type: Boolean, default: false },
    // Coupon code whose limit was already used up when the paid order was
    // written; the discount was given without counting a use.
    couponNotConsumed: { type: String, default: null },
    duplicateOrderNumbers: { type: [String], default: [] },
    resolvedAt: { type: Date, default: null },
    resolvedNote: { type: String, default: "" },
  },
  { _id: false }
);

const OrderLegalConsentSchema = new mongoose.Schema(
  {
    version: { type: String, default: "" },
    acceptedAt: { type: Date, default: null },
    ip: { type: String, default: "" },
  },
  { _id: false }
);

// MNG shipment creation state. "pending" while a create call is in flight,
// "failed" keeps the order out of "shipped" until the admin retries.
const OrderShipmentSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["pending", "created", "failed"],
      default: "pending",
    },
    provider: { type: String, default: "mng" },
    manual: { type: Boolean, default: false },
    referenceId: { type: String, default: null },
    shipmentId: { type: String, default: null },
    lastError: { type: String, default: "" },
    attempts: { type: Number, default: 0 },
    createdAt: { type: Date, default: null },
    updatedAt: { type: Date, default: null },
  },
  { _id: false }
);

// When each status e-mail went to the customer, so none is sent twice.
const OrderCustomerNotificationsSchema = new mongoose.Schema(
  {
    shippedAt: { type: Date, default: null },
    trackingAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
  },
  { _id: false }
);

const OrderSchema = new mongoose.Schema(
  {
    orderNumber: { type: String, unique: true, index: true },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: false,
      default: null,
    },
    customer: { type: CustomerSnapshotSchema, default: () => ({}) },
    invoice: { type: OrderInvoiceSchema, default: () => ({}) },
    invoicePdf: { type: OrderInvoicePdfSchema, default: null },

    items: { type: [OrderItemSchema], default: [] },

    address: { type: AddressSnapshotSchema, required: true },
    note: { type: String, default: "" },

    subtotal: { type: Number, required: true },
    shipping: { type: Number, required: true, default: 0 },
    shippingName: { type: String, default: "Standart Kargo" },
    total: { type: Number, required: true },

    coupon: {
      couponId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Coupon",
        default: null,
      },
      assignmentId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "CouponAssignment",
        default: null,
      },
      code: { type: String, default: null },
      template: { type: String, default: null },
      audience: { type: String, default: null },
      percentage: { type: Number, default: 0 },
      minSubtotal: { type: Number, default: 0 },
      eligibleSubtotal: { type: Number, default: 0 },
      discountAmount: { type: Number, default: 0 },
    },

    status: {
      type: String,
      enum: ["pending", "paid", "shipped", "completed", "cancelled"],
      default: "pending",
    },

    tracking: {
      provider: { type: String, default: "mng" },
      barcode: { type: String, default: null },
      trackingUrl: { type: String, default: null },
      shipmentId: { type: String, default: null },
      referenceId: { type: String, default: null },
      statusCode: { type: Number, default: null },
      statusLabel: { type: String, default: null },
      estimatedDeliveryDate: { type: String, default: null },
      shippedAt: { type: Date, default: null },
      deliveredAt: { type: Date, default: null },
      lastSyncedAt: { type: Date, default: null },
    },
    shipment: { type: OrderShipmentSchema, default: undefined },
    customerNotifications: { type: OrderCustomerNotificationsSchema, default: undefined },

    payment: { type: PaymentSchema, default: () => ({}) },
    pricing: { type: OrderPricingSchema, default: null },
    flags: { type: OrderFlagsSchema, default: null },
    legalConsent: { type: OrderLegalConsentSchema, default: null },
    accounting: {
      stockApplied: { type: Boolean, default: false },
      couponConsumed: { type: Boolean, default: false },
      stockUsage: { type: [OrderStockUsageSchema], default: [] },
      accountedAt: { type: Date, default: null },
      revertedAt: { type: Date, default: null },
    },
  },
  { timestamps: true }
);

// Admin list / dashboard: newest first. Account page: one customer's orders.
// {user, createdAt} also serves plain `user` lookups.
OrderSchema.index({ createdAt: -1 });
OrderSchema.index({ user: 1, createdAt: -1 });
OrderSchema.index({ status: 1, createdAt: -1 });

export default mongoose.models["Order"] || mongoose.model("Order", OrderSchema);
