import { ObjectId } from "mongodb";
import { operatorStatuses } from "../../config/domain-models.js";

export class OperatorInputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const applicationFields = ["farmName", "district", "contactPhone", "address", "description"];
const queryFields = ["q", "status", "district", "page", "limit"];

function plainInput(body, fields) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).length === 0 || Object.keys(body).some((key) => !fields.includes(key))) {
    throw new OperatorInputError("Provide only supported application fields.");
  }
}

function validText(value, label, maximum, { optional = false, multiline = false } = {}) {
  if (optional && (value === null || (typeof value === "string" && !value.trim()))) return null;
  const controls = multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/ : /[\x00-\x1f\x7f]/;
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > maximum || controls.test(text)) {
    throw new OperatorInputError(label + " must contain between 1 and " + maximum + " valid characters.");
  }
  return text;
}

function contactPhone(value) {
  const phone = validText(value, "Contact phone", 32, { optional: true });
  if (phone === null) return null;
  const digits = phone.replace(/\D/g, "");
  if (!/^\+?[0-9][0-9 ().-]*[0-9]$/.test(phone) || digits.length < 7 || digits.length > 15) {
    throw new OperatorInputError("Provide a valid contact phone number.");
  }
  return phone;
}

export function parseApplicationBody(body, { partial = false } = {}) {
  plainInput(body, applicationFields);
  const values = {};
  if (!partial || Object.hasOwn(body, "farmName")) values.farmName = validText(body.farmName, "Farm name", 160);
  if (!partial || Object.hasOwn(body, "district")) values.district = validText(body.district, "District", 80);
  if (Object.hasOwn(body, "contactPhone")) values.contactPhone = contactPhone(body.contactPhone);
  if (Object.hasOwn(body, "address")) values.address = validText(body.address, "Address", 500, { optional: true, multiline: true });
  if (Object.hasOwn(body, "description")) values.description = validText(body.description, "Description", 2000, { optional: true, multiline: true });
  return values;
}

export function parseReviewBody(body) {
  plainInput(body, ["status", "reviewNote", "expectedUpdatedAt"]);
  if (typeof body.status !== "string" || !operatorStatuses.includes(body.status)) {
    throw new OperatorInputError("Select a valid review status.");
  }
  const expectedUpdatedAt = typeof body.expectedUpdatedAt === "string" ? new Date(body.expectedUpdatedAt) : null;
  if (!expectedUpdatedAt || !Number.isFinite(expectedUpdatedAt.getTime()) ||
      expectedUpdatedAt.toISOString() !== body.expectedUpdatedAt) {
    throw new OperatorInputError("Provide the application's current updatedAt value before reviewing it.");
  }
  const reviewNote = body.reviewNote === undefined ? null : validText(body.reviewNote, "Review note", 1000, { optional: true, multiline: true });
  if (body.status !== "verified" && !reviewNote) {
    throw new OperatorInputError("Provide a review note for rejected or reopened applications.");
  }
  return { status: body.status, reviewNote, expectedUpdatedAt };
}

function positiveInteger(value, fallback, maximum, label) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) {
    throw new OperatorInputError(label + " must be a positive integer.");
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number > maximum) throw new OperatorInputError("Invalid " + label.toLowerCase() + ".");
  return number;
}

export function parseOperatorQuery(query) {
  if (Object.keys(query).some((key) => !queryFields.includes(key))) {
    throw new OperatorInputError("Unsupported operator filter.");
  }
  const filter = {};
  if (query.status !== undefined) {
    if (typeof query.status !== "string" || !operatorStatuses.includes(query.status)) {
      throw new OperatorInputError("Invalid status.");
    }
    filter.status = query.status;
  }
  if (query.district !== undefined) filter.district = validText(query.district, "District", 80);
  if (query.q !== undefined) {
    if (typeof query.q !== "string" || query.q.length > 100 || /[\x00-\x1f\x7f]/.test(query.q)) {
      throw new OperatorInputError("Search must be text of up to 100 characters.");
    }
    const search = query.q.trim();
    if (search) {
      const literal = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      filter.$or = [
        { farmName: literal }, { district: literal }, { userId: literal },
        { "account.name": literal }, { "account.email": literal },
      ];
    }
  }
  return {
    filter,
    page: positiveInteger(query.page, 1, Number.MAX_SAFE_INTEGER, "Page"),
    limit: positiveInteger(query.limit, 10, 50, "Limit"),
  };
}

export function parseApplicationId(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) {
    throw new OperatorInputError("Invalid application ID.");
  }
  return new ObjectId(value);
}
