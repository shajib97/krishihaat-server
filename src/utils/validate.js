import mongoose from "mongoose";
import { badRequest } from "./AppError.js";
import { districts } from "./districts.js";

const controlCharacters = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

export function isObjectId(value) {
  return typeof value === "string" && /^[a-f0-9]{24}$/i.test(value);
}

export function objectId(value, label = "ID") {
  if (!isObjectId(value)) throw badRequest("Invalid " + label + ".");
  return new mongoose.Types.ObjectId(value);
}

export function text(value, label, { max = 200, min = 1, required = true } = {}) {
  if (value === undefined || value === null || value === "") {
    if (required) throw badRequest(label + " is required.");
    return undefined;
  }
  if (typeof value !== "string" || controlCharacters.test(value)) throw badRequest("Enter a valid " + label.toLowerCase() + ".");
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw badRequest(label + " must be " + min + " to " + max + " characters.");
  }
  return trimmed;
}

export function wholeNumber(value, label, { min = 0, max = 10_000_000 } = {}) {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (!Number.isInteger(number) || number < min || number > max) {
    throw badRequest(label + " must be a whole number" + (min > 0 ? " of at least " + min : "") + ".");
  }
  return number;
}

export function amount(value, label, { min = 0, allowZero = true, max = 10_000_000 } = {}) {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number) || number < min || (!allowZero && number <= 0) || number > max) {
    throw badRequest(label + " must be a valid amount" + (allowZero ? "" : " greater than 0") + ".");
  }
  return Math.round(number * 100) / 100;
}

export function oneOf(value, options, label) {
  if (!options.includes(value)) throw badRequest("Choose a valid " + label.toLowerCase() + ".");
  return value;
}

export function district(value, label = "District", { required = true } = {}) {
  const name = text(value, label, { max: 80, required });
  if (name !== undefined && !districts.includes(name)) throw badRequest("Select one of the 64 districts of Bangladesh.");
  return name;
}

export function phone(value, { required = true } = {}) {
  const number = text(value, "Phone", { max: 32, required });
  if (number !== undefined && (!/^\+?[0-9][0-9 ().-]*[0-9]$/.test(number) || !/^\d{7,15}$/.test(number.replace(/\D/g, "")))) {
    throw badRequest("Enter a valid phone number.");
  }
  return number;
}

export function imageUrl(value, label = "Image", { required = false } = {}) {
  const url = text(value, label + " URL", { max: 2048, required });
  if (url === undefined) return undefined;
  if (url.startsWith("/") && !url.startsWith("//")) return url;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.href;
  } catch { /* fall through */ }
  throw badRequest("Enter a valid " + label.toLowerCase() + " URL.");
}

export function date(value, label) {
  const parsed = typeof value === "string" || value instanceof Date ? new Date(value) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) throw badRequest("Enter a valid " + label.toLowerCase() + ".");
  return parsed;
}

export function onlyFields(body, allowed) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badRequest("Send a JSON object.");
  const extra = Object.keys(body).filter((key) => !allowed.includes(key));
  if (extra.length) throw badRequest("Unsupported field: " + extra[0] + ".");
  return body;
}

// Start of today in Bangladesh time (UTC+6). Harvest dates compare against this.
export function startOfBangladeshToday(now = Date.now()) {
  const offset = 6 * 3600000;
  const day = new Date(now + offset).toISOString().slice(0, 10);
  return new Date(Date.parse(day + "T00:00:00.000Z") - offset);
}

export function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function pagination(query, defaultLimit = 10) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(query.limit, 10) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
}
