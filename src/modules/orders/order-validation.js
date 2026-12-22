import { ObjectId } from "mongodb";
import { orderStatuses } from "../../config/domain-models.js";

export class OrderInputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function identifier(value, label) {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) {
    throw new OrderInputError("Invalid " + label.toLowerCase() + ".");
  }
  return new ObjectId(value);
}

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) throw new OrderInputError(label + " must be a positive whole number.");
  return value;
}

function requiredText(value, label, maximum, multiline = false) {
  const controls = multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/ : /[\x00-\x1f\x7f]/;
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > maximum || controls.test(text)) {
    throw new OrderInputError(label + " must contain between 1 and " + maximum + " valid characters.");
  }
  return text;
}

function allowFields(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new OrderInputError("Provide only supported preorder fields.");
  }
}

function fulfillmentInput(value) {
  allowFields(value, ["method", "contactName", "contactPhone", "address"]);
  if (!["delivery", "collection"].includes(value.method)) throw new OrderInputError("Select delivery or collection.");
  const contactPhone = requiredText(value.contactPhone, "Contact phone", 32);
  const digits = contactPhone.replace(/\D/g, "");
  if (!/^\+?[0-9][0-9 ().-]*[0-9]$/.test(contactPhone) || digits.length < 7 || digits.length > 15) {
    throw new OrderInputError("Provide a valid contact phone number.");
  }
  const fulfillment = {
    method: value.method,
    contactName: requiredText(value.contactName, "Contact name", 120),
    contactPhone,
  };
  if (value.method === "delivery") fulfillment.address = requiredText(value.address, "Delivery address", 500, true);
  else if (value.address !== undefined && value.address !== null && value.address !== "") {
    throw new OrderInputError("A delivery address is only needed for delivery.");
  }
  return fulfillment;
}

export function parsePreorderBody(body) {
  allowFields(body, ["requestId", "batchId", "quantityGrams", "expectedPriceMinorPerKg", "expectedDeliveryFeeMinor", "fulfillment"]);
  if (typeof body.requestId !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(body.requestId)) {
    throw new OrderInputError("Provide a unique request ID.");
  }
  const expectedDeliveryFeeMinor = body.expectedDeliveryFeeMinor ?? 0;
  if (!Number.isSafeInteger(expectedDeliveryFeeMinor) || expectedDeliveryFeeMinor < 0) {
    throw new OrderInputError("Expected delivery charge must be a nonnegative number of paisa.");
  }
  return {
    requestId: body.requestId.toLowerCase(),
    batchId: identifier(body.batchId, "Harvest batch ID"),
    quantityGrams: positiveInteger(body.quantityGrams, "Quantity in grams"),
    expectedPriceMinorPerKg: positiveInteger(body.expectedPriceMinorPerKg, "Expected price"),
    expectedDeliveryFeeMinor,
    fulfillment: fulfillmentInput(body.fulfillment),
  };
}

export function parseOrderId(value) {
  return identifier(value, "Order ID");
}

function pageNumber(value, fallback, maximum, label) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) throw new OrderInputError("Invalid " + label.toLowerCase() + ".");
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number > maximum) throw new OrderInputError("Invalid " + label.toLowerCase() + ".");
  return number;
}

export function parseOrderQuery(query) {
  if (Object.keys(query).some((key) => !["status", "page", "limit"].includes(key))) throw new OrderInputError("Unsupported order filter.");
  const filter = {};
  if (query.status !== undefined) {
    if (typeof query.status !== "string" || !orderStatuses.includes(query.status)) throw new OrderInputError("Invalid order status.");
    filter.status = query.status;
  }
  return {
    filter,
    page: pageNumber(query.page, 1, 100000, "Page"),
    limit: pageNumber(query.limit, 10, 50, "Limit"),
  };
}

export function calculateOrderTotal(quantityGrams, priceMinorPerKg, deliveryFeeMinor = 0) {
  // The currency's minor unit is paisa. Round to the nearest paisa, half up.
  if (!Number.isSafeInteger(deliveryFeeMinor) || deliveryFeeMinor < 0) throw new OrderInputError("Invalid delivery charge.");
  const subtotal = (BigInt(quantityGrams) * BigInt(priceMinorPerKg) + 500n) / 1000n;
  const total = subtotal + BigInt(deliveryFeeMinor);
  if (subtotal < 1n || total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new OrderInputError("The selected quantity and price produce an invalid order total.");
  }
  return Number(total);
}
