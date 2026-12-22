import { ObjectId } from "mongodb";
import { cropStatuses } from "../../config/domain-models.js";
import { cropCategoryFilter, normalizeCropCategory, storedCropCategories } from "../../config/crop-categories.js";

export class CropInputError extends Error {}

const fields = ["name", "slug", "category", "description", "imageUrl", "season", "status"];
const queryFields = ["q", "category", "status", "page", "limit"];

function requiredText(value, label, maximum, multiline = false) {
  if (typeof value !== "string") throw new CropInputError(label + " is required.");
  const text = value.trim();
  const controls = multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/ : /[\x00-\x1f\x7f]/;
  if (!text || text.length > maximum || controls.test(text)) {
    throw new CropInputError(label + " must contain between 1 and " + maximum + " valid characters.");
  }
  return text;
}

function cropSlug(value) {
  const slug = requiredText(value, "Slug", 120);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new CropInputError("Slug must use lowercase letters, digits and single hyphens.");
  }
  return slug;
}

function makeSlug(name) {
  const slug = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!slug) throw new CropInputError("Provide an English-letter slug for this crop name.");
  return cropSlug(slug);
}

function enumValue(value, allowed, label) {
  if (typeof value !== "string" || !allowed.includes(value)) {
    throw new CropInputError("Invalid " + label.toLowerCase() + ".");
  }
  return value;
}

export function readImageUrl(value) {
  if (value === null || (typeof value === "string" && !value.trim())) return null;
  const imageUrl = requiredText(value, "Image URL", 2048);
  if (/\s|\\/.test(imageUrl)) throw new CropInputError("Image URL must not contain spaces or backslashes.");

  const origin = "https://krishihaat.invalid";
  try {
    const url = new URL(imageUrl, origin);
    if (imageUrl.startsWith("/") && !imageUrl.startsWith("//") && url.origin === origin &&
        url.pathname !== "/" && !/%2f|%5c/i.test(url.pathname)) return imageUrl;
    if (imageUrl.startsWith("https://") && url.protocol === "https:" && url.hostname && !url.username && !url.password) {
      return imageUrl;
    }
  } catch {
    // Return the same validation message for malformed and unsupported URLs.
  }
  throw new CropInputError("Image URL must be an HTTPS URL or a local asset path.");
}

export function parseCropBody(body, { partial = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some((key) => !fields.includes(key)) ||
      (partial && Object.keys(body).length === 0)) {
    throw new CropInputError("Provide only supported crop fields.");
  }
  const values = {};
  if (!partial || Object.hasOwn(body, "name")) values.name = requiredText(body.name, "Crop name", 120);
  if (Object.hasOwn(body, "slug")) values.slug = cropSlug(body.slug);
  else if (!partial) values.slug = makeSlug(values.name);
  if (!partial || Object.hasOwn(body, "category")) values.category = normalizeCropCategory(enumValue(body.category, storedCropCategories, "Category"));
  if (!partial || Object.hasOwn(body, "description")) values.description = requiredText(body.description, "Description", 3000, true);
  if (Object.hasOwn(body, "imageUrl")) values.imageUrl = readImageUrl(body.imageUrl);
  if (Object.hasOwn(body, "season")) values.season = body.season === null || body.season === "" ? null : requiredText(body.season, "Season", 160);
  if (Object.hasOwn(body, "status")) values.status = enumValue(body.status, cropStatuses, "Status");
  else if (!partial) values.status = "draft";
  return values;
}

function positiveInteger(value, fallback, maximum, label) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) {
    throw new CropInputError(label + " must be a positive integer.");
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number > maximum) throw new CropInputError("Invalid " + label.toLowerCase() + ".");
  return number;
}

export function parseCropQuery(query) {
  if (Object.keys(query).some((key) => !queryFields.includes(key))) {
    throw new CropInputError("Unsupported catalog filter.");
  }
  const filter = {};
  if (query.category !== undefined) filter.category = cropCategoryFilter(enumValue(query.category, storedCropCategories, "Category"));
  if (query.status !== undefined) filter.status = enumValue(query.status, cropStatuses, "Status");
  if (query.q !== undefined) {
    if (typeof query.q !== "string" || query.q.length > 100 || /[\x00-\x1f\x7f]/.test(query.q)) {
      throw new CropInputError("Search must be text of up to 100 characters.");
    }
    const search = query.q.trim();
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const literal = new RegExp(escaped, "i");
      filter.$or = [{ name: literal }, { slug: literal }];
    }
  }
  return {
    filter,
    page: positiveInteger(query.page, 1, Number.MAX_SAFE_INTEGER, "Page"),
    limit: positiveInteger(query.limit, 10, 50, "Limit"),
  };
}

export function parseCropId(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) {
    throw new CropInputError("Invalid crop ID.");
  }
  return new ObjectId(value);
}
