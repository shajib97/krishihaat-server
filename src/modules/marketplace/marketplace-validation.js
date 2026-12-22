import { ObjectId } from "mongodb";
import { cropCategoryFilter, storedCropCategories } from "../../config/crop-categories.js";

export class MarketplaceInputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const sortOptions = Object.freeze({
  upcoming: { expectedHarvestAt: 1, _id: 1 },
  low: { priceMinorPerKg: 1, expectedHarvestAt: 1, _id: 1 },
  high: { priceMinorPerKg: -1, expectedHarvestAt: 1, _id: 1 },
  newest: { createdAt: -1, _id: 1 },
});

function text(value, label, maximum) {
  if (typeof value !== "string" || value.length > maximum || /[\x00-\x1f\x7f]/.test(value)) {
    throw new MarketplaceInputError(label + " must be text of up to " + maximum + " characters.");
  }
  return value.trim();
}

function escaped(value) {
  return value.replace(/[.*+?^$\{\}()|[\]\\]/g, "\\$&");
}

function numberValue(value, label, minimum, maximum) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new MarketplaceInputError(label + " must be a whole number.");
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
    throw new MarketplaceInputError("Invalid " + label.toLowerCase() + ".");
  }
  return number;
}

export function parseMarketplaceQuery(query, { crops = false } = {}) {
  const allowed = crops
    ? ["q", "category", "page", "limit"]
    : ["q", "category", "district", "cropId", "minPriceMinor", "maxPriceMinor", "sort", "page", "limit", "inStock"];
  if (Object.keys(query).some((key) => !allowed.includes(key))) {
    throw new MarketplaceInputError("Unsupported marketplace filter.");
  }

  const page = query.page === undefined ? 1 : numberValue(query.page, "Page", 1, 100000);
  const limit = query.limit === undefined ? (crops ? 12 : 9) : numberValue(query.limit, "Limit", 1, 50);
  const search = query.q === undefined ? "" : text(query.q, "Search", 100);
  const category = query.category === undefined ? "" : text(query.category, "Category", 40);
  if (query.category !== undefined && !storedCropCategories.includes(category)) {
    throw new MarketplaceInputError("Invalid crop category.");
  }

  const baseFilter = {};
  const joinedFilter = {};
  if (category) (crops ? baseFilter : joinedFilter)[crops ? "category" : "crop.category"] = cropCategoryFilter(category);
  if (search) {
    const literal = new RegExp(escaped(search), "i");
    if (crops) baseFilter.$or = [{ name: literal }, { slug: literal }, { category: literal }];
    else joinedFilter.$or = [
      { title: literal }, { "crop.name": literal }, { "crop.slug": literal }, { "crop.category": literal },
      { "farm.farmName": literal }, { district: literal }, { slug: literal },
    ];
  }
  if (crops) return { baseFilter, page, limit };

  if (query.district !== undefined) {
    const district = text(query.district, "District", 80);
    if (!district) throw new MarketplaceInputError("Select a valid district.");
    baseFilter.district = new RegExp("^" + escaped(district) + "$", "i");
  }
  if (query.cropId !== undefined) {
    if (typeof query.cropId !== "string" || !/^[a-f0-9]{24}$/i.test(query.cropId)) throw new MarketplaceInputError("Invalid crop ID.");
    baseFilter.cropId = new ObjectId(query.cropId);
  }

  const minPrice = query.minPriceMinor === undefined ? undefined
    : numberValue(query.minPriceMinor, "Minimum price", 0, Number.MAX_SAFE_INTEGER);
  const maxPrice = query.maxPriceMinor === undefined ? undefined
    : numberValue(query.maxPriceMinor, "Maximum price", 1, Number.MAX_SAFE_INTEGER);
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
    throw new MarketplaceInputError("Minimum price cannot exceed maximum price.");
  }
  if (minPrice !== undefined || maxPrice !== undefined) {
    baseFilter.priceMinorPerKg = {
      ...(minPrice !== undefined ? { $gte: minPrice } : {}),
      ...(maxPrice !== undefined ? { $lte: maxPrice } : {}),
    };
  }
  if (query.inStock !== undefined && !["0", "1", "true", "false"].includes(query.inStock)) {
    throw new MarketplaceInputError("Invalid in-stock filter.");
  }
  if (["1", "true"].includes(query.inStock)) {
    baseFilter.availableQuantityGrams = { $gt: 0 };
  }
  const sort = query.sort ?? "upcoming";
  if (typeof sort !== "string" || !Object.hasOwn(sortOptions, sort)) throw new MarketplaceInputError("Invalid marketplace sort.");
  return { baseFilter, joinedFilter, sort: sortOptions[sort], page, limit };
}

export function parseHarvestSlug(value) {
  if (typeof value !== "string" || value.length > 120 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) {
    throw new MarketplaceInputError("Invalid harvest listing.");
  }
  return value;
}
