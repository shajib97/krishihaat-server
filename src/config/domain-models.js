import { storedCropCategories } from "./crop-categories.js";
export { cropCategories } from "./crop-categories.js";

export const COLLECTIONS = Object.freeze({
  crops: "crops",
  operators: "operator_profiles",
  batches: "harvest_batches",
  orders: "orders",
  payments: "payments",
  paymentCheckouts: "payment_checkouts",
  refunds: "refunds",
  reviews: "reviews",
});

export const cropStatuses = Object.freeze(["draft", "active", "archived"]);
export const operatorStatuses = Object.freeze(["pending", "verified", "rejected"]);
export const batchStatuses = Object.freeze(["draft", "open", "closed", "harvested", "dispatched", "delivered", "cancelled"]);
export const paymentProviders = Object.freeze(["sslcommerz", "stripe"]);
export const orderStatuses = Object.freeze(["pending_payment", "confirmed", "awaiting_harvest", "ready_for_collection", "out_for_delivery", "completed", "cancellation_requested", "cancelled", "expired"]);

const date = { bsonType: "date" };
const objectId = { bsonType: "objectId" };
const accountId = { bsonType: "string", minLength: 1, maxLength: 128, pattern: "^\\S+$" };
const slug = { bsonType: "string", minLength: 1, maxLength: 120, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$" };
const currency = { enum: ["BDT"] };

function text(maxLength) {
  return { bsonType: "string", minLength: 1, maxLength, pattern: "\\S" };
}

// Quantities use grams and monetary values use integer paisa. BSON Long is
// supported for larger whole numbers without accepting fractional values.
function integer(minimum = 0) {
  return { bsonType: ["int", "long"], minimum, maximum: Number.MAX_SAFE_INTEGER };
}

function documentSchema(required, properties) {
  return {
    bsonType: "object",
    required: [...required, "createdAt", "updatedAt"],
    additionalProperties: false,
    properties: {
      _id: objectId,
      createdAt: date,
      updatedAt: date,
      ...properties,
    },
  };
}

const cropSchema = documentSchema(
  ["slug", "name", "category", "description", "status"],
  {
    slug,
    name: text(120),
    category: { enum: storedCropCategories },
    season: text(160),
    description: text(3000),
    imageUrl: { bsonType: "string", maxLength: 2048, pattern: "^(?:https://|/[^/])\\S+$" },
    status: { enum: cropStatuses },
  },
);

const operatorSchema = documentSchema(
  ["userId", "farmName", "district", "status"],
  {
    userId: accountId,
    farmName: text(160),
    district: text(80),
    contactPhone: text(32),
    address: text(500),
    description: text(2000),
    status: { enum: operatorStatuses },
    reviewedBy: accountId,
    reviewedAt: date,
    reviewNote: text(1000),
  },
);

const batchSchema = documentSchema(
  ["slug", "cropId", "operatorId", "district", "expectedHarvestAt", "totalQuantityGrams", "availableQuantityGrams", "priceMinorPerKg", "currency", "status"],
  {
    slug,
    cropId: objectId,
    operatorId: accountId,
    district: text(80),
    expectedHarvestAt: date,
    title: text(160),
    imageUrl: { bsonType: "string", maxLength: 2048, pattern: "^(?:https://|/[^/])\\S+$" },
    totalQuantityGrams: integer(1),
    availableQuantityGrams: integer(),
    minimumOrderGrams: integer(1),
    deliveryFeeMinor: integer(),
    priceMinorPerKg: integer(1),
    currency,
    status: { enum: batchStatuses },
    description: text(2000),
  },
);

const fulfillmentSchema = {
  bsonType: "object",
  required: ["method", "contactName", "contactPhone"],
  additionalProperties: false,
  properties: {
    method: { enum: ["delivery", "collection"] },
    contactName: text(120),
    contactPhone: text(32),
    address: text(500),
  },
  oneOf: [
    { properties: { method: { enum: ["collection"] } } },
    { required: ["address"], properties: { method: { enum: ["delivery"] } } },
  ],
};

const orderSchema = documentSchema(
  ["orderNumber", "buyerId", "operatorId", "batchId", "cropId", "cropName", "expectedHarvestAt", "quantityGrams", "priceMinorPerKg", "totalMinor", "currency", "fulfillment", "status"],
  {
    orderNumber: text(80),
    buyerId: accountId,
    operatorId: accountId,
    batchId: objectId,
    cropId: objectId,
    cropName: text(120),
    expectedHarvestAt: date,
    quantityGrams: integer(1),
    priceMinorPerKg: integer(1),
    totalMinor: integer(1),
    deliveryFeeMinor: integer(),
    currency,
    fulfillment: fulfillmentSchema,
    status: { enum: orderStatuses },
    expiresAt: date,
    cancellationReason: text(500),
  },
);

const paymentSchema = documentSchema(
  ["orderId", "provider", "merchantReference", "amountMinor", "currency", "status"],
  {
    orderId: objectId,
    provider: { enum: paymentProviders },
    merchantReference: text(160),
    providerTransactionId: text(255),
    amountMinor: integer(1),
    currency,
    status: { enum: ["pending", "succeeded", "failed", "cancelled"] },
    verifiedAt: date,
  },
);

const checkoutSchema = documentSchema(
  ["orderId", "paymentId", "provider", "status"],
  {
    orderId: objectId,
    paymentId: objectId,
    provider: { enum: paymentProviders },
    status: { enum: ["initializing", "ready", "uncertain"] },
    checkoutUrl: { bsonType: "string", maxLength: 4096, pattern: "^https://" },
    providerSessionId: text(255),
  },
);
const refundSchema = documentSchema(
  ["orderId", "paymentId", "reference", "amountMinor", "currency", "status"],
  {
    orderId: objectId,
    paymentId: objectId,
    reference: text(160),
    providerRefundId: text(255),
    amountMinor: integer(1),
    currency,
    status: { enum: ["requested", "processing", "succeeded", "failed", "rejected"] },
    reason: text(500),
    resolvedAt: date,
  },
);

const reviewSchema = documentSchema(
  ["orderId", "batchId", "operatorId", "buyerId", "rating", "comment"],
  {
    orderId: objectId,
    batchId: objectId,
    operatorId: accountId,
    buyerId: accountId,
    buyerName: text(120),
    rating: { ...integer(1), maximum: 5 },
    comment: text(500),
  },
);

export const domainModels = [
  {
    name: COLLECTIONS.crops,
    validator: { $jsonSchema: cropSchema },
    indexes: [
      { key: { slug: 1 }, name: "crop_slug_uidx", unique: true },
      { key: { status: 1, category: 1, name: 1 }, name: "crop_status_category_name_idx" },
    ],
  },
  {
    name: COLLECTIONS.operators,
    validator: { $jsonSchema: operatorSchema },
    indexes: [
      { key: { userId: 1 }, name: "operator_user_uidx", unique: true },
      { key: { status: 1, createdAt: -1 }, name: "operator_status_created_idx" },
      { key: { district: 1 }, name: "operator_district_idx" },
    ],
  },
  {
    name: COLLECTIONS.batches,
    validator: {
      $and: [
        { $jsonSchema: batchSchema },
        { $expr: { $and: [{ $lte: ["$availableQuantityGrams", "$totalQuantityGrams"] }, { $lte: [{ $ifNull: ["$minimumOrderGrams", 1] }, "$totalQuantityGrams"] }] } },
      ],
    },
    indexes: [
      { key: { slug: 1 }, name: "batch_slug_uidx", unique: true },
      { key: { operatorId: 1, createdAt: -1 }, name: "batch_operator_created_idx" },
      { key: { status: 1, expectedHarvestAt: 1 }, name: "batch_status_harvest_idx" },
      { key: { cropId: 1, status: 1, expectedHarvestAt: 1 }, name: "batch_crop_status_harvest_idx" },
      { key: { district: 1, status: 1, expectedHarvestAt: 1 }, name: "batch_district_status_harvest_idx" },
    ],
  },
  {
    name: COLLECTIONS.orders,
    validator: { $jsonSchema: orderSchema },
    indexes: [
      { key: { orderNumber: 1 }, name: "order_number_uidx", unique: true },
      { key: { buyerId: 1, createdAt: -1 }, name: "order_buyer_created_idx" },
      { key: { operatorId: 1, status: 1, createdAt: -1 }, name: "order_operator_status_created_idx" },
      { key: { batchId: 1, status: 1 }, name: "order_batch_status_idx" },
      { key: { status: 1, expiresAt: 1 }, name: "order_status_expiry_idx" },
      { key: { status: 1, createdAt: -1 }, name: "order_status_created_idx" },
    ],
  },
  {
    name: COLLECTIONS.payments,
    validator: { $jsonSchema: paymentSchema },
    indexes: [
      { key: { provider: 1, merchantReference: 1 }, name: "payment_merchant_reference_uidx", unique: true },
      {
        key: { provider: 1, providerTransactionId: 1 },
        name: "payment_provider_transaction_uidx",
        unique: true,
        partialFilterExpression: { providerTransactionId: { $type: "string" } },
      },
      { key: { orderId: 1, createdAt: -1 }, name: "payment_order_created_idx" },
      { key: { status: 1, createdAt: -1 }, name: "payment_status_created_idx" },
    ],
  },
  {
    name: COLLECTIONS.paymentCheckouts,
    validator: { $jsonSchema: checkoutSchema },
    indexes: [
      { key: { orderId: 1 }, name: "checkout_order_uidx", unique: true },
      { key: { paymentId: 1 }, name: "checkout_payment_uidx", unique: true },
      { key: { provider: 1, providerSessionId: 1 }, name: "checkout_provider_session_uidx", unique: true,
        partialFilterExpression: { providerSessionId: { $type: "string" } } },
    ],
  },
  {
    name: COLLECTIONS.refunds,
    validator: { $jsonSchema: refundSchema },
    indexes: [
      { key: { reference: 1 }, name: "refund_reference_uidx", unique: true },
      {
        key: { paymentId: 1, providerRefundId: 1 },
        name: "refund_provider_uidx",
        unique: true,
        partialFilterExpression: { providerRefundId: { $type: "string" } },
      },
      { key: { orderId: 1, createdAt: -1 }, name: "refund_order_created_idx" },
      { key: { status: 1, createdAt: -1 }, name: "refund_status_created_idx" },
    ],
  },
  {
    name: COLLECTIONS.reviews,
    validator: { $jsonSchema: reviewSchema },
    indexes: [
      { key: { orderId: 1 }, name: "review_order_uidx", unique: true },
      { key: { batchId: 1, createdAt: -1 }, name: "review_batch_created_idx" },
      { key: { buyerId: 1, createdAt: -1 }, name: "review_buyer_created_idx" },
    ],
  },
];
