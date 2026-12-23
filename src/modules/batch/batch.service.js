import { Batch } from "./batch.model.js";
import { Crop } from "../crop/crop.model.js";
import { Order } from "../order/order.model.js";
import { badRequest, conflict, notFound } from "../../utils/AppError.js";
import {
  amount, date, district, escapeRegex, imageUrl, objectId, onlyFields, pagination, startOfBangladeshToday, text, wholeNumber,
} from "../../utils/validate.js";
import { cropCategories } from "../../utils/districts.js";
import { batchStatuses } from "./batch.model.js";

export function toBatch(batch, extras = {}) {
  return {
    id: batch._id.toString(),
    cropId: batch.cropId.toString(),
    cropName: batch.cropName,
    category: batch.category,
    title: batch.title,
    description: batch.description,
    image: batch.image || "",
    district: batch.district,
    harvestDate: new Date(batch.harvestDate).toISOString(),
    totalKg: batch.totalKg,
    availableKg: batch.availableKg,
    soldKg: batch.totalKg - batch.availableKg,
    pricePerKg: batch.pricePerKg,
    minOrderKg: batch.minOrderKg,
    deliveryCharge: batch.deliveryCharge,
    status: batch.status,
    operatorName: batch.operatorName,
    operatorEmail: batch.operatorEmail,
    farmName: batch.farmName,
    createdAt: batch.createdAt ? new Date(batch.createdAt).toISOString() : null,
    ...extras,
  };
}

// Optional feature: each card shows the farm's average buyer rating.
async function farmRatings(emails) {
  if (!emails.length) return new Map();
  const rows = await Order.aggregate([
    { $match: { operatorEmail: { $in: [...new Set(emails)] }, "review.rating": { $exists: true } } },
    { $group: { _id: "$operatorEmail", average: { $avg: "$review.rating" }, count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((row) => [row._id, { farmRating: Math.round(row.average * 10) / 10, farmReviewCount: row.count }]));
}

async function withFarmRatings(batches) {
  const ratings = await farmRatings(batches.map((batch) => batch.operatorEmail));
  return batches.map((batch) => toBatch(batch, ratings.get(batch.operatorEmail) ?? { farmRating: 0, farmReviewCount: 0 }));
}

const sortOptions = {
  "price-asc": { pricePerKg: 1, createdAt: -1 },
  "price-desc": { pricePerKg: -1, createdAt: -1 },
  "harvest-soonest": { harvestDate: 1, createdAt: -1 },
  newest: { createdAt: -1 },
};

// Challenge 1 + 3: search, filter, sort and pagination all run in MongoDB.
export async function listOpenBatches(query) {
  const filter = { status: "open" };
  if (typeof query.search === "string" && query.search.trim()) {
    const pattern = new RegExp(escapeRegex(query.search.trim().slice(0, 100)), "i");
    filter.$or = [{ title: pattern }, { cropName: pattern }];
  }
  if (cropCategories.includes(query.category)) filter.category = query.category;
  if (typeof query.district === "string" && query.district.trim()) filter.district = query.district.trim().slice(0, 80);
  if (query.inStock === "true") filter.availableKg = { $gt: 0 };
  const sortBy = sortOptions[query.sort] ?? sortOptions.newest;

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(query.limit) || 9));
  const [batches, total, districts] = await Promise.all([
    Batch.find(filter).sort(sortBy).skip((page - 1) * limit).limit(limit).lean(),
    Batch.countDocuments(filter),
    Batch.distinct("district", { status: "open" }),
  ]);
  return { batches: await withFarmRatings(batches), total, page, totalPages: Math.ceil(total / limit), districts: districts.sort() };
}

export async function getBatch(id) {
  const batch = await Batch.findById(objectId(id, "batch ID")).lean();
  if (!batch) throw notFound("Harvest batch not found");
  const [[rated], ratings] = await Promise.all([
    Order.aggregate([
      { $match: { batchId: batch._id, "review.rating": { $exists: true } } },
      { $group: { _id: null, average: { $avg: "$review.rating" }, count: { $sum: 1 } } },
    ]),
    farmRatings([batch.operatorEmail]),
  ]);
  return toBatch(batch, {
    rating: rated ? Math.round(rated.average * 10) / 10 : 0,
    reviewCount: rated?.count ?? 0,
    ...(ratings.get(batch.operatorEmail) ?? { farmRating: 0, farmReviewCount: 0 }),
  });
}

export async function getBatchReviews(id) {
  const orders = await Order.find({ batchId: objectId(id, "batch ID"), "review.rating": { $exists: true } })
    .sort({ "review.createdAt": -1 }).limit(20).lean();
  return orders.map((order) => ({
    id: order._id.toString(), buyerName: order.buyerName.split(" ")[0], rating: order.review.rating,
    comment: order.review.comment, createdAt: order.review.createdAt.toISOString(),
  }));
}

function parseBatch(body, { partial = false } = {}) {
  onlyFields(body, ["cropId", "title", "description", "image", "district", "harvestDate", "totalKg", "pricePerKg", "minOrderKg", "deliveryCharge"]);
  const data = {};
  const has = (key) => !partial || key in body;
  if (has("cropId")) data.cropId = objectId(body.cropId, "crop");
  if (has("title")) data.title = text(body.title, "Title", { min: 3, max: 160 });
  if (has("description")) data.description = text(body.description, "Description", { min: 10, max: 2000 });
  if ("image" in body) data.image = imageUrl(body.image, "Batch image") ?? "";
  if (has("district")) data.district = district(body.district);
  if (has("harvestDate")) {
    data.harvestDate = date(body.harvestDate, "Harvest date");
    if (data.harvestDate < startOfBangladeshToday(Date.now() + 86400000)) throw badRequest("Harvest date must be a future date.");
  }
  if (has("totalKg")) data.totalKg = wholeNumber(body.totalKg, "Total kg", { min: 1 });
  if (has("pricePerKg")) data.pricePerKg = amount(body.pricePerKg, "Price per kg", { allowZero: false });
  if (has("minOrderKg")) data.minOrderKg = wholeNumber(body.minOrderKg, "Minimum order", { min: 1 });
  if (has("deliveryCharge")) data.deliveryCharge = amount(body.deliveryCharge, "Delivery charge");
  if (partial && !Object.keys(data).length) throw badRequest("Nothing to update.");
  return data;
}

async function activeCrop(cropId) {
  const crop = await Crop.findOne({ _id: cropId, isActive: true }).lean();
  if (!crop) throw badRequest("Choose an active crop. Inactive crops cannot be used for new batches.");
  return crop;
}

async function ownBatch(operator, id) {
  const batch = await Batch.findOne({ _id: objectId(id, "batch ID"), operatorEmail: operator.email }).lean();
  if (!batch) throw notFound("Harvest batch not found");
  return batch;
}

// Only a verified operator reaches this (verifyVerifiedOperator).
export async function createBatch(operator, body) {
  const data = parseBatch(body);
  const crop = await activeCrop(data.cropId);
  if (data.minOrderKg > data.totalKg) throw badRequest("Minimum order cannot be more than the total kg.");
  const batch = await Batch.create({
    ...data,
    image: data.image || crop.image || "",
    cropName: crop.name,
    category: crop.category,
    availableKg: data.totalKg,
    status: "open",
    operatorName: operator.name,
    operatorEmail: operator.email,
    farmName: operator.farmName || operator.name,
  });
  return toBatch(batch.toObject());
}

// Edit only while open; totalKg cannot go below the kg already sold.
export async function updateBatch(operator, id, body) {
  const batch = await ownBatch(operator, id);
  if (batch.status !== "open") throw conflict("Only open batches can be edited.");
  const data = parseBatch(body, { partial: true });
  if (data.cropId && data.cropId.toString() !== batch.cropId.toString()) {
    const crop = await activeCrop(data.cropId);
    data.cropName = crop.name;
    data.category = crop.category;
  }
  const soldKg = batch.totalKg - batch.availableKg;
  const totalKg = data.totalKg ?? batch.totalKg;
  if (totalKg < soldKg) throw badRequest("Total kg cannot be lower than the " + soldKg + " kg already sold.");
  if ((data.minOrderKg ?? batch.minOrderKg) > totalKg) throw badRequest("Minimum order cannot be more than the total kg.");
  if (data.totalKg !== undefined) data.availableKg = totalKg - soldKg;

  // The conditions keep this safe if a payment lands while the operator is editing.
  const updated = await Batch.findOneAndUpdate(
    { _id: batch._id, status: "open", availableKg: batch.availableKg },
    { $set: data },
    { returnDocument: "after", runValidators: true, lean: true },
  );
  if (!updated) throw conflict("This batch changed while you were editing. Reload and try again.");
  return toBatch(updated);
}

// A batch can be deleted only if it has no confirmed (paid) orders.
export async function deleteBatch(operator, id) {
  const batch = await ownBatch(operator, id);
  if (await Order.exists({ batchId: batch._id, paymentStatus: { $in: ["paid", "refund_pending"] } })) {
    throw conflict("This batch has paid orders and cannot be deleted. Cancel it instead.");
  }
  await Order.deleteMany({ batchId: batch._id, status: { $in: ["pending", "failed"] } });
  await Batch.deleteOne({ _id: batch._id });
}

// Batch Status Rules: open → dispatched | cancelled, dispatched → delivered.
const transitions = { open: ["dispatched", "cancelled"], dispatched: ["delivered"], delivered: [], cancelled: [] };

export async function updateBatchStatus(operator, id, body) {
  onlyFields(body, ["status"]);
  const status = body.status;
  if (!batchStatuses.includes(status)) throw badRequest("Choose a valid batch status.");
  const batch = await ownBatch(operator, id);
  if (!transitions[batch.status].includes(status)) {
    throw conflict("A " + batch.status + " batch cannot be changed to " + status + ".");
  }
  const updated = await Batch.findOneAndUpdate(
    { _id: batch._id, status: batch.status }, { $set: { status } }, { returnDocument: "after", lean: true },
  );
  if (!updated) throw conflict("This batch changed. Reload and try again.");

  // All of the batch's orders follow the batch.
  if (status === "dispatched") {
    await Order.updateMany({ batchId: batch._id, status: "confirmed" }, { $set: { status: "dispatched" } });
  } else if (status === "delivered") {
    await Order.updateMany({ batchId: batch._id, status: "dispatched" }, { $set: { status: "delivered" } });
  } else if (status === "cancelled") {
    await Order.updateMany({ batchId: batch._id, status: "confirmed" }, { $set: { status: "cancelled", paymentStatus: "refund_pending" } });
    await Order.updateMany({ batchId: batch._id, status: "pending" }, { $set: { status: "cancelled" } });
  }
  return toBatch(updated);
}

export async function listOperatorBatches(operator, query) {
  const filter = { operatorEmail: operator.email };
  if (batchStatuses.includes(query.status)) filter.status = query.status;
  if (typeof query.search === "string" && query.search.trim()) {
    const pattern = new RegExp(escapeRegex(query.search.trim().slice(0, 100)), "i");
    filter.$or = [{ title: pattern }, { cropName: pattern }, { district: pattern }];
  }
  const { page, limit, skip } = pagination(query, 10);
  const [batches, total] = await Promise.all([
    Batch.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Batch.countDocuments(filter),
  ]);
  return { batches: batches.map((batch) => toBatch(batch)), total, page, totalPages: Math.ceil(total / limit) };
}

// The buyer list for one of the operator's batches, with a summary on top.
export async function getBatchOrders(operator, id, query) {
  const batch = await ownBatch(operator, id);
  const filter = { batchId: batch._id, status: { $nin: ["pending", "failed"] } };
  const { page, limit, skip } = pagination(query, 20);
  const [orders, total, [summary]] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Order.countDocuments(filter),
    Order.aggregate([
      { $match: { batchId: batch._id, paymentStatus: "paid" } },
      { $group: { _id: null, totalOrders: { $sum: 1 }, kgSold: { $sum: "$quantityKg" }, revenue: { $sum: "$totalAmount" } } },
    ]),
  ]);
  return {
    batch: toBatch(batch),
    summary: {
      totalOrders: summary?.totalOrders ?? 0,
      kgSold: batch.totalKg - batch.availableKg,
      kgLeft: batch.availableKg,
      revenue: summary?.revenue ?? 0,
    },
    orders: orders.map((order) => ({
      id: order._id.toString(), buyerName: order.buyerName, buyerEmail: order.buyerEmail, buyerPhone: order.buyerPhone,
      deliveryDistrict: order.deliveryDistrict, deliveryAddress: order.deliveryAddress, quantityKg: order.quantityKg,
      totalAmount: order.totalAmount, status: order.status, paymentStatus: order.paymentStatus, tranId: order.tranId,
      createdAt: order.createdAt.toISOString(),
    })),
    total, page, totalPages: Math.ceil(total / limit),
  };
}

// Admin: read-only list of every batch.
export async function listAllBatches(query) {
  const filter = {};
  if (batchStatuses.includes(query.status)) filter.status = query.status;
  if (typeof query.search === "string" && query.search.trim()) {
    const pattern = new RegExp(escapeRegex(query.search.trim().slice(0, 100)), "i");
    filter.$or = [{ title: pattern }, { cropName: pattern }, { farmName: pattern }, { operatorEmail: pattern }];
  }
  const { page, limit, skip } = pagination(query, 10);
  const [batches, total] = await Promise.all([
    Batch.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Batch.countDocuments(filter),
  ]);
  return { batches: batches.map((batch) => toBatch(batch)), total, page, totalPages: Math.ceil(total / limit) };
}
