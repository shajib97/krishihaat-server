import { Crop } from "./crop.model.js";
import { Batch } from "../batch/batch.model.js";
import { badRequest, conflict, notFound } from "../../utils/AppError.js";
import { escapeRegex, imageUrl, objectId, oneOf, onlyFields, text } from "../../utils/validate.js";
import { cropCategories } from "../../utils/districts.js";

const fields = ["name", "category", "image", "season", "description", "isActive"];

export function toCrop(crop, batchCount) {
  return {
    id: crop._id.toString(),
    name: crop.name,
    category: crop.category,
    image: crop.image || "",
    season: crop.season || "",
    description: crop.description || "",
    isActive: crop.isActive !== false,
    createdAt: crop.createdAt?.toISOString?.() ?? null,
    ...(batchCount === undefined ? {} : { batchCount }),
  };
}

function parseCrop(body, { partial = false } = {}) {
  onlyFields(body, fields);
  const crop = {};
  if (!partial || "name" in body) crop.name = text(body.name, "Crop name", { min: 2, max: 120 });
  if (!partial || "category" in body) crop.category = oneOf(body.category, cropCategories, "Category");
  if ("image" in body) crop.image = imageUrl(body.image, "Crop image") ?? "";
  if ("season" in body) crop.season = text(body.season, "Season", { max: 120, required: false }) ?? "";
  if ("description" in body) crop.description = text(body.description, "Description", { max: 1000, required: false }) ?? "";
  if ("isActive" in body) {
    if (typeof body.isActive !== "boolean") throw badRequest("isActive must be true or false.");
    crop.isActive = body.isActive;
  }
  if (partial && !Object.keys(crop).length) throw badRequest("Nothing to update.");
  return crop;
}

async function uniqueName(name, exceptId) {
  const existing = await Crop.findOne({ name: new RegExp("^" + escapeRegex(name) + "$", "i"), ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).lean();
  if (existing) throw conflict("A crop with this name already exists.");
}

export async function listActiveCrops() {
  const crops = await Crop.find({ isActive: true }).sort({ category: 1, name: 1 }).lean();
  return crops.map((crop) => toCrop(crop));
}

// Admin table: every crop with how many batches use it.
export async function listAllCrops(query) {
  const filter = {};
  if (cropCategories.includes(query.category)) filter.category = query.category;
  if (query.status === "active") filter.isActive = true;
  if (query.status === "inactive") filter.isActive = false;
  if (typeof query.search === "string" && query.search.trim()) filter.name = new RegExp(escapeRegex(query.search.trim().slice(0, 100)), "i");
  const crops = await Crop.find(filter).sort({ createdAt: -1 }).lean();
  const counts = await Batch.aggregate([
    { $match: { cropId: { $in: crops.map((crop) => crop._id) } } },
    { $group: { _id: "$cropId", count: { $sum: 1 } } },
  ]);
  const byCrop = new Map(counts.map((row) => [row._id.toString(), row.count]));
  return crops.map((crop) => toCrop(crop, byCrop.get(crop._id.toString()) ?? 0));
}

export async function createCrop(body) {
  const data = parseCrop(body);
  await uniqueName(data.name);
  return toCrop((await Crop.create(data)).toObject(), 0);
}

export async function updateCrop(id, body) {
  const _id = objectId(id, "crop ID");
  const data = parseCrop(body, { partial: true });
  if (data.name) await uniqueName(data.name, _id);
  const crop = await Crop.findByIdAndUpdate(_id, { $set: data }, { returnDocument: "after", runValidators: true, lean: true });
  if (!crop) throw notFound("Crop not found");
  return toCrop(crop);
}

// A crop used by any batch cannot be deleted; the admin can only make it inactive.
export async function deleteCrop(id) {
  const _id = objectId(id, "crop ID");
  if (await Batch.exists({ cropId: _id })) {
    throw conflict("This crop is used by a harvest batch. Make it inactive instead of deleting it.");
  }
  const crop = await Crop.findByIdAndDelete(_id).lean();
  if (!crop) throw notFound("Crop not found");
}
