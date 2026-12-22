import { ObjectId } from "mongodb";
import { batchTerms } from "./batch-terms.js";
import { Router } from "express";
import { batchStatuses, COLLECTIONS } from "../../config/domain-models.js";
import { normalizeCropCategory } from "../../config/crop-categories.js";
import { databaseIds } from "../account/account.js";
import { BatchInputError, parseBatchBody, parseBatchId, parseBatchQuery } from "./batch-validation.js";

import { applyBatchFulfillment } from "./batch-fulfillment.js";
import { parseOrderQuery, OrderInputError } from "../orders/order-validation.js";
import { orderResponse } from "../orders/order.routes.js";
import { orderPaymentStatuses } from "../orders/order-payment-status.js";

const transitions = {
  draft: ["draft", "open", "cancelled"],
  open: ["open", "closed", "harvested", "dispatched", "cancelled"],
  closed: ["closed", "open", "harvested", "dispatched", "cancelled"],
  harvested: [],
  dispatched: ["delivered"],
  delivered: [],
  cancelled: [],
};

function cropResponse(crop) {
  return crop ? {
    id: crop._id.toString(), name: crop.name, slug: crop.slug,
    category: normalizeCropCategory(crop.category), status: crop.status, imageUrl: crop.imageUrl ?? null,
  } : null;
}

function batchResponse(batch, crop) {
  return {
    id: batch._id.toString(),
    slug: batch.slug,
    cropId: batch.cropId.toString(),
    crop: cropResponse(crop),
    title: batch.title ?? crop?.name ?? batch.slug,
    imageUrl: batch.imageUrl ?? null,
    operatorId: batch.operatorId,
    district: batch.district,
    expectedHarvestAt: batch.expectedHarvestAt.toISOString(),
    totalQuantityGrams: batch.totalQuantityGrams,
    availableQuantityGrams: batch.availableQuantityGrams,
    reservedQuantityGrams: batch.totalQuantityGrams - batch.availableQuantityGrams,
    priceMinorPerKg: batch.priceMinorPerKg,
    ...batchTerms(batch),
    currency: batch.currency,
    status: batch.status,
    description: batch.description ?? null,
    createdAt: batch.createdAt.toISOString(),
    updatedAt: batch.updatedAt.toISOString(),
  };
}

function paging(page, limit, total) {
  const totalPages = Math.ceil(total / limit);
  return { page: Math.min(page, Math.max(1, totalPages)), limit, total, totalPages };
}

function requireUpcomingHarvest(date) {
  // Harvest dates are calendar days in Bangladesh.
  const today = new Date(Date.now() + 6 * 3600000).toISOString().slice(0, 10);
  const harvestDay = new Date(date.getTime() + 6 * 3600000).toISOString().slice(0, 10);
  if (harvestDay < today) throw new BatchInputError("Expected harvest date cannot be in the past.");
}

const cropLookup = [
  { $lookup: {
    from: COLLECTIONS.crops, localField: "cropId", foreignField: "_id",
    pipeline: [{ $project: { name: 1, slug: 1, category: 1, status: 1, imageUrl: 1 } }],
    as: "linkedCrops",
  } },
  { $set: { crop: { $arrayElemAt: ["$linkedCrops", 0] } } },
  { $unset: "linkedCrops" },
];

export function createOperatorBatchRouter({ db }) {
  const router = Router();
  const batches = db.collection(COLLECTIONS.batches);
  const crops = db.collection(COLLECTIONS.crops);
  const profiles = db.collection(COLLECTIONS.operators);
  const orders = db.collection(COLLECTIONS.orders);

  function transaction(callback) {
    return db.client.withSession((session) => session.withTransaction(
      () => callback(session),
      { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" }, readPreference: "primary" },
    ));
  }

  async function verifiedFarm(userId, session) {
    const account = await db.collection("user").findOne(
      { _id: { $in: databaseIds(userId) }, role: "operator", operatorVerified: true },
      { session, projection: { _id: 1 } },
    );
    const farm = await profiles.findOne({ userId, status: "verified" }, { session, projection: { district: 1 } });
    if (!account || !farm) throw new BatchInputError("A verified farm profile is required to manage harvests.", 403);
    return farm;
  }

  async function activeCrop(id, session) {
    const crop = await crops.findOne({ _id: id, status: "active" }, { session });
    if (!crop) throw new BatchInputError("Select an active crop from the catalog.", 409);
    // Serialize new references with crop deletion and archival.
    await crops.updateOne({ _id: id, status: "active" }, {
      $set: { updatedAt: new Date(Math.max(Date.now(), crop.updatedAt.getTime() + 1)) },
    }, { session });
    return crop;
  }

  router.get("/crops", async (req, res) => {
    const { search, page, limit } = parseBatchQuery(req.query, { crops: true });
    const filter = { status: "active" };
    if (search) filter.$or = [{ name: search }, { slug: search }];
    const pagination = paging(page, limit, await crops.countDocuments(filter));
    const records = await crops.find(filter).sort({ name: 1, _id: 1 })
      .skip((pagination.page - 1) * limit).limit(limit).toArray();
    return res.json({ success: true, crops: records.map(cropResponse), pagination });
  });

  router.get("/", async (req, res) => {
    const { filter, search, page, limit } = parseBatchQuery(req.query);
    const owner = { operatorId: req.auth.user.id };
    const pipeline = [{ $match: { ...owner, ...filter } }, ...cropLookup];
    if (search) pipeline.push({ $match: { $or: [{ title: search }, { slug: search }, { district: search }, { "crop.name": search }, { "crop.slug": search }] } });
    const [matching, counts] = await Promise.all([
      batches.aggregate([...pipeline, { $count: "count" }]).next(),
      batches.aggregate([{ $match: owner }, { $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
    ]);
    const pagination = paging(page, limit, matching?.count ?? 0);
    const summary = { total: 0, ...Object.fromEntries(batchStatuses.map((status) => [status, 0])) };
    for (const entry of counts) {
      summary[entry._id] = entry.count;
      summary.total += entry.count;
    }
    const records = await batches.aggregate([
      ...pipeline, { $sort: { createdAt: -1, _id: 1 } },
      { $skip: (pagination.page - 1) * limit }, { $limit: limit },
    ]).toArray();
    return res.json({ success: true, batches: records.map((batch) => batchResponse(batch, batch.crop)), pagination, summary });
  });

  router.get("/:id/orders", async (req, res) => {
    const id = parseBatchId(req.params.id);
    const operatorId = req.auth.user.id;
    await verifiedFarm(operatorId);
    const batch = await batches.findOne({ _id: id, operatorId });
    if (!batch) throw new BatchInputError("Harvest batch not found.", 404);
    const { filter, page, limit } = parseOrderQuery(req.query);
    const owner = { batchId: id, operatorId };
    const paid = ["confirmed", "awaiting_harvest", "ready_for_collection", "out_for_delivery", "completed"];
    const [total, totals] = await Promise.all([
      orders.countDocuments({ ...owner, ...filter }),
      orders.aggregate([{ $match: owner }, { $group: {
        _id: null, totalOrders: { $sum: 1 },
        soldGrams: { $sum: { $cond: [{ $in: ["$status", paid] }, "$quantityGrams", 0] } },
        revenueMinor: { $sum: { $cond: [{ $in: ["$status", paid] }, "$totalMinor", 0] } },
      } }]).next(),
    ]);
    const pagination = paging(page, limit, total);
    const records = await orders.find({ ...owner, ...filter }).sort({ createdAt: -1, _id: 1 })
      .skip((pagination.page - 1) * limit).limit(limit).toArray();
    const paymentStatuses = await orderPaymentStatuses(db, records);
    return res.json({
      success: true, orders: records.map(order => {
        const paymentStatus = paymentStatuses.get(order._id.toString()) || "unpaid";
        const data = orderResponse(order);
        return { ...data, fulfillment: paymentStatus === "paid" ? data.fulfillment : null, paymentStatus };
      }),
      pagination,
      summary: {
        totalOrders: totals?.totalOrders ?? 0, soldGrams: totals?.soldGrams ?? 0,
        revenueMinor: totals?.revenueMinor ?? 0, availableGrams: batch.availableQuantityGrams,
      },
    });
  });
  router.get("/:id", async (req, res) => {
    const batch = await batches.aggregate([
      { $match: { _id: parseBatchId(req.params.id), operatorId: req.auth.user.id } }, ...cropLookup,
    ]).next();
    if (!batch) throw new BatchInputError("Harvest batch not found.", 404);
    return res.json({ success: true, batch: batchResponse(batch, batch.crop) });
  });

  router.post("/", async (req, res) => {
    const { values } = parseBatchBody(req.body);
    requireUpcomingHarvest(values.expectedHarvestAt);
    const owner = req.auth.user.id;
    const record = await transaction(async (session) => {
      const farm = await verifiedFarm(owner, session);
      const crop = await activeCrop(values.cropId, session);
      const now = new Date();
      const id = new ObjectId();
      const batch = {
        ...values,
        _id: id, slug: crop.slug.slice(0, 90).replace(/-+$/, "") + "-" + id.toString(),
        operatorId: owner, district: values.district ?? farm.district, title: values.title ?? crop.name,
        availableQuantityGrams: values.totalQuantityGrams, currency: "BDT",
        createdAt: now, updatedAt: now,
      };
      if (batch.description === null) delete batch.description;
      if (batch.imageUrl === null) delete batch.imageUrl;
      await batches.insertOne(batch, { session });
      return batchResponse(batch, crop);
    });
    res.location("/api/operator/batches/" + record.id);
    return res.status(201).json({ success: true, batch: record });
  });

  router.patch("/:id", async (req, res) => {
    const id = parseBatchId(req.params.id);
    const { values, expectedUpdatedAt } = parseBatchBody(req.body, { partial: true });
    const owner = req.auth.user.id;
    const record = await transaction(async (session) => {
      await verifiedFarm(owner, session);
      const existing = await batches.findOne({ _id: id, operatorId: owner }, { session });
      if (!existing) throw new BatchInputError("Harvest batch not found.", 404);
      if (existing.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
        throw new BatchInputError("This harvest batch has changed. Refresh it before editing.", 409);
      }

      const status = values.status ?? existing.status;
      if (!transitions[existing.status].includes(status)) throw new BatchInputError("This harvest status transition is not allowed.", 409);

      const fulfillmentChange = ["dispatched", "delivered", "cancelled"].includes(status);
      if ((fulfillmentChange || existing.status === "dispatched") && Object.keys(values).some(field => field !== "status")) {
        throw new BatchInputError("Change fulfillment status separately from inventory or harvest details.", 409);
      }

      const reserved = existing.totalQuantityGrams - existing.availableQuantityGrams;
      const total = values.totalQuantityGrams ?? existing.totalQuantityGrams;
      if (total < reserved) throw new BatchInputError("Total quantity cannot be lower than the reserved quantity.", 409);
      const terms = batchTerms(existing);
      const minimum = values.minimumOrderGrams ?? terms.minimumOrderGrams;
      if (minimum > total) throw new BatchInputError("Minimum order cannot exceed total harvest quantity.", 409);

      const cropChanged = values.cropId !== undefined && !values.cropId.equals(existing.cropId);
      const priceChanged = values.priceMinorPerKg !== undefined && values.priceMinorPerKg !== existing.priceMinorPerKg;
      const dateChanged = values.expectedHarvestAt !== undefined && values.expectedHarvestAt.getTime() !== existing.expectedHarvestAt.getTime();
      const districtChanged = values.district !== undefined && values.district !== existing.district;
      if (cropChanged && existing.status !== "draft") throw new BatchInputError("Only draft batches can change crops.", 409);
      const termsChanged = (values.minimumOrderGrams !== undefined && values.minimumOrderGrams !== terms.minimumOrderGrams) ||
        (values.deliveryFeeMinor !== undefined && values.deliveryFeeMinor !== terms.deliveryFeeMinor);
      if (cropChanged || priceChanged || dateChanged || districtChanged || termsChanged) {
        const hasOrder = await orders.findOne({ batchId: id }, { session, projection: { _id: 1 } });
        if (reserved > 0 || hasOrder) throw new BatchInputError("Crop, price, harvest date, growing district and order terms cannot change after reservations.", 409);
      }
      if (status === "harvested" && await orders.findOne({ batchId: id, status: { $nin: ["cancelled", "expired"] } }, { session, projection: { _id: 1 } })) {
        throw new BatchInputError("Dispatch batches with existing orders to update buyer fulfillment.", 409);
      }
      const harvestDate = values.expectedHarvestAt ?? existing.expectedHarvestAt;
      if (dateChanged || (status === "open" && existing.status !== "open")) requireUpcomingHarvest(harvestDate);
      const cropId = values.cropId ?? existing.cropId;
      const crop = cropChanged || (status === "open" && existing.status !== "open")
        ? await activeCrop(cropId, session)
        : await crops.findOne({ _id: cropId }, { session });

      const set = {
        ...values,
        updatedAt: new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1)),
      };
      // Persist legacy terms before a total quantity edit can change their defaults.
      if (values.totalQuantityGrams !== undefined && existing.minimumOrderGrams === undefined) {
        set.minimumOrderGrams = minimum;
      }
      if (fulfillmentChange) {
        set.availableQuantityGrams = await applyBatchFulfillment(db, existing, status, session);
      } else if (values.totalQuantityGrams !== undefined) set.availableQuantityGrams = total - reserved;
      const update = { $set: set };
      for (const field of ["description", "imageUrl"]) {
        if (values[field] !== null) continue;
        delete set[field];
        (update.$unset ??= {})[field] = "";
      }
      const batch = await batches.findOneAndUpdate({ _id: id, operatorId: owner }, update, { session, returnDocument: "after" });
      return batchResponse(batch, crop);
    });
    return res.json({ success: true, batch: record });
  });

  router.delete("/:id", async (req, res) => {
    const id = parseBatchId(req.params.id);
    const owner = req.auth.user.id;
    await transaction(async session => {
      await verifiedFarm(owner, session);
      const batch = await batches.findOne({ _id: id, operatorId: owner }, { session });
      if (!batch) throw new BatchInputError("Harvest batch not found.", 404);
      if (batch.availableQuantityGrams !== batch.totalQuantityGrams ||
          await orders.findOne({ batchId: id, status: { $nin: ["cancelled", "expired"] } }, { session, projection: { _id: 1 } })) {
        throw new BatchInputError("This harvest has active or fulfilled orders and cannot be deleted.", 409);
      }
      await batches.deleteOne({ _id: id, operatorId: owner }, { session });
    });
    return res.json({ success: true });
  });

  router.use((error, _req, res, next) => {
    if (error instanceof BatchInputError || error instanceof OrderInputError) return res.status(error.status).json({ success: false, message: error.message });
    if (error.code === 11000) return res.status(409).json({ success: false, message: "A batch with that listing identifier already exists." });
    if (error.code === 121) return res.status(400).json({ success: false, message: "Batch data does not match the harvest requirements." });
    if (error.code === 20) return res.status(503).json({ success: false, message: "Harvest updates require MongoDB transaction support." });
    return next(error);
  });
  return router;
}

export function createAdminBatchRouter({ db }) {
  const router = Router();
  const batches = db.collection(COLLECTIONS.batches);
  router.get("/", async (req, res) => {
    const { filter, search, page, limit } = parseBatchQuery(req.query);
    const farmLookup = [
      { $lookup: {
        from: COLLECTIONS.operators, localField: "operatorId", foreignField: "userId",
        pipeline: [{ $project: { farmName: 1 } }], as: "farms",
      } },
      { $set: { farmName: { $ifNull: [{ $first: "$farms.farmName" }, null] } } },
      { $unset: "farms" },
    ];
    const pipeline = [{ $match: filter }, ...cropLookup, ...farmLookup];
    if (search) pipeline.push({ $match: { $or: [
      { title: search }, { slug: search }, { district: search }, { "crop.name": search }, { farmName: search },
    ] } });
    const matching = await batches.aggregate([...pipeline, { $count: "count" }]).next();
    const pagination = paging(page, limit, matching?.count ?? 0);
    const records = await batches.aggregate([
      ...pipeline, { $sort: { createdAt: -1, _id: 1 } },
      { $skip: (pagination.page - 1) * limit }, { $limit: limit },
      { $lookup: {
        from: COLLECTIONS.orders, localField: "_id", foreignField: "batchId",
        pipeline: [
          { $match: { status: { $in: ["confirmed", "awaiting_harvest", "ready_for_collection", "out_for_delivery", "completed"] } } },
          { $group: { _id: null, soldGrams: { $sum: "$quantityGrams" } } },
        ], as: "sales",
      } },
    ]).toArray();
    return res.json({
      success: true,
      batches: records.map(batch => ({
        ...batchResponse(batch, batch.crop),
        farmName: batch.farmName,
        soldGrams: batch.sales[0]?.soldGrams ?? 0,
      })),
      pagination,
    });
  });
  router.use((error, _req, res, next) => {
    if (error instanceof BatchInputError) return res.status(error.status).json({ success: false, message: error.message });
    return next(error);
  });
  return router;
}
