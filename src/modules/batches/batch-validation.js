import { ObjectId } from "mongodb";
import { batchStatuses } from "../../config/domain-models.js";
import { districts } from "../account/profile.js";
import { CropInputError, readImageUrl } from "../crops/crop-validation.js";

export class BatchInputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const writableFields = ["cropId", "title", "imageUrl", "district", "expectedHarvestAt", "totalQuantityGrams", "priceMinorPerKg", "minimumOrderGrams", "deliveryFeeMinor", "description", "status"];

export function parseBatchId(value, label = "Batch ID") {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) {
    throw new BatchInputError("Invalid " + label.toLowerCase() + ".");
  }
  return new ObjectId(value);
}

function dateValue(value, label) {
  if (typeof value !== "string") throw new BatchInputError(label + " must be an ISO date.");
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) {
    throw new BatchInputError(label + " must be an ISO date.");
  }
  return date;
}

function wholeNumber(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new BatchInputError(label + " must be a positive whole number.");
  }
  return value;
}

function description(value) {
  if (value === null || (typeof value === "string" && !value.trim())) return null;
  if (typeof value !== "string" || value.trim().length > 2000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) {
    throw new BatchInputError("Description must contain up to 2000 valid characters.");
  }
  return value.trim();
}

function batchStatus(value) {
  if (typeof value !== "string" || !batchStatuses.includes(value)) throw new BatchInputError("Invalid batch status.");
  return value;
}

export function parseBatchBody(body, { partial = false } = {}) {
  const allowed = partial ? [...writableFields, "expectedUpdatedAt"] : writableFields;
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some((key) => !allowed.includes(key))) {
    throw new BatchInputError("Provide only supported harvest batch fields.");
  }
  const values = {};
  if (!partial || Object.hasOwn(body, "cropId")) values.cropId = parseBatchId(body.cropId, "Crop ID");
  if (Object.hasOwn(body, "title")) {
    if (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 160 || /[\x00-\x1f\x7f]/.test(body.title)) {
      throw new BatchInputError("Enter a harvest title of up to 160 characters.");
    }
    values.title = body.title.trim();
  }
  if (Object.hasOwn(body, "district")) {
    if (!districts.includes(body.district)) throw new BatchInputError("Select a Bangladesh district.");
    values.district = body.district;
  }
  if (Object.hasOwn(body, "imageUrl")) {
    try { values.imageUrl = readImageUrl(body.imageUrl); }
    catch (error) { if (error instanceof CropInputError) throw new BatchInputError(error.message); throw error; }
  }
  if (!partial || Object.hasOwn(body, "expectedHarvestAt")) values.expectedHarvestAt = dateValue(body.expectedHarvestAt, "Expected harvest date");
  if (!partial || Object.hasOwn(body, "totalQuantityGrams")) values.totalQuantityGrams = wholeNumber(body.totalQuantityGrams, "Total quantity in grams");
  if (!partial || Object.hasOwn(body, "priceMinorPerKg")) values.priceMinorPerKg = wholeNumber(body.priceMinorPerKg, "Price per kilogram in paisa");
  if (Object.hasOwn(body, "minimumOrderGrams")) values.minimumOrderGrams = wholeNumber(body.minimumOrderGrams, "Minimum order in grams");
  if (Object.hasOwn(body, "deliveryFeeMinor")) {
    if (!Number.isSafeInteger(body.deliveryFeeMinor) || body.deliveryFeeMinor < 0) throw new BatchInputError("Delivery charge must be a nonnegative number of paisa.");
    values.deliveryFeeMinor = body.deliveryFeeMinor;
  }
  if (Object.hasOwn(body, "description")) values.description = description(body.description);
  if (Object.hasOwn(body, "status")) values.status = batchStatus(body.status);
  if (!partial) {
    values.status ??= "draft";
    values.minimumOrderGrams ??= Math.min(1000, values.totalQuantityGrams);
    values.deliveryFeeMinor ??= 0;
    if (values.minimumOrderGrams > values.totalQuantityGrams) throw new BatchInputError("Minimum order cannot exceed total harvest quantity.");
    if (!["draft", "open"].includes(values.status)) throw new BatchInputError("New harvest batches must be draft or open.");
    return { values };
  }
  if (!Object.keys(values).length) throw new BatchInputError("Provide a field to update.");
  return { values, expectedUpdatedAt: dateValue(body.expectedUpdatedAt, "Current updatedAt value") };
}

function positiveInteger(value, fallback, maximum, label) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(number) || number > maximum) {
    throw new BatchInputError("Invalid " + label.toLowerCase() + ".");
  }
  return number;
}

export function parseBatchQuery(query, { crops = false } = {}) {
  const allowed = crops ? ["q", "page", "limit"] : ["q", "status", "cropId", "page", "limit"];
  if (Object.keys(query).some((key) => !allowed.includes(key))) throw new BatchInputError("Unsupported harvest filter.");
  let search = null;
  if (query.q !== undefined) {
    if (typeof query.q !== "string" || query.q.length > 100 || /[\x00-\x1f\x7f]/.test(query.q)) {
      throw new BatchInputError("Search must be text of up to 100 characters.");
    }
    const text = query.q.trim();
    if (text) search = new RegExp(text.replace(/[.*+?^$\{\}()|[\]\\]/g, "\\$&"), "i");
  }
  const filter = {};
  if (!crops && query.status !== undefined) filter.status = batchStatus(query.status);
  if (!crops && query.cropId !== undefined) filter.cropId = parseBatchId(query.cropId, "Crop ID");
  return {
    filter, search,
    page: positiveInteger(query.page, 1, Number.MAX_SAFE_INTEGER, "Page"),
    limit: positiveInteger(query.limit, 10, 50, "Limit"),
  };
}
