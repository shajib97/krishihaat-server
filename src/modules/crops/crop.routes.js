import { Router } from "express";
import { COLLECTIONS } from "../../config/domain-models.js";
import { CropInputError, parseCropBody, parseCropId, parseCropQuery } from "./crop-validation.js";

function serializeCrop(crop, batchCount) {
  return {
    id: crop._id.toString(),
    name: crop.name,
    slug: crop.slug,
    category: crop.category,
    description: crop.description,
    imageUrl: crop.imageUrl ?? null,
    status: crop.status,
    batchCount,
    createdAt: crop.createdAt.toISOString(),
    updatedAt: crop.updatedAt.toISOString(),
  };
}

function notFound(res) {
  return res.status(404).json({ success: false, message: "Crop not found." });
}

export function createAdminCropRouter({ db }) {
  const router = Router();
  const crops = db.collection(COLLECTIONS.crops);
  const batches = db.collection(COLLECTIONS.batches);

  async function respondWithCrop(res, crop, status = 200) {
    if (!crop) return notFound(res);
    const count = await batches.countDocuments({ cropId: crop._id });
    return res.status(status).json({ success: true, crop: serializeCrop(crop, count) });
  }

  router.get("/", async (req, res) => {
    const { filter, page: requestedPage, limit } = parseCropQuery(req.query);
    const [total, counts] = await Promise.all([
      crops.countDocuments(filter),
      crops.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
    ]);
    const summary = { total: 0, active: 0, draft: 0, archived: 0 };
    for (const entry of counts) {
      summary[entry._id] = entry.count;
      summary.total += entry.count;
    }
    const totalPages = Math.ceil(total / limit);
    const page = Math.min(requestedPage, Math.max(1, totalPages));
    const records = await crops.aggregate([
      { $match: filter },
      { $sort: { name: 1, _id: 1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      {
        $lookup: {
          from: COLLECTIONS.batches,
          localField: "_id",
          foreignField: "cropId",
          pipeline: [{ $count: "count" }],
          as: "batchStats",
        },
      },
    ]).toArray();
    res.json({
      success: true,
      crops: records.map((crop) => serializeCrop(crop, crop.batchStats[0]?.count ?? 0)),
      pagination: { page, limit, total, totalPages },
      summary,
    });
  });

  router.get("/:id", async (req, res) => {
    const crop = await crops.findOne({ _id: parseCropId(req.params.id) });
    return respondWithCrop(res, crop);
  });

  router.post("/", async (req, res) => {
    const values = parseCropBody(req.body);
    if (values.imageUrl === null) delete values.imageUrl;
    const now = new Date();
    const crop = { ...values, createdAt: now, updatedAt: now };
    const { insertedId } = await crops.insertOne(crop);
    res.location("/api/admin/crops/" + insertedId.toString());
    return res.status(201).json({ success: true, crop: serializeCrop({ ...crop, _id: insertedId }, 0) });
  });

  router.patch("/:id", async (req, res) => {
    const id = parseCropId(req.params.id);
    const values = parseCropBody(req.body, { partial: true });
    const update = { $set: { ...values, updatedAt: new Date() } };
    if (values.imageUrl === null) {
      delete update.$set.imageUrl;
      update.$unset = { imageUrl: "" };
    }
    const crop = await crops.findOneAndUpdate({ _id: id }, update, { returnDocument: "after" });
    return respondWithCrop(res, crop);
  });

  // Archiving preserves the crop ID and all existing harvest/order references.
  router.delete("/:id", async (req, res) => {
    const crop = await crops.findOneAndUpdate(
      { _id: parseCropId(req.params.id) },
      [{ $set: {
        status: "archived",
        updatedAt: { $cond: [{ $eq: ["$status", "archived"] }, "$updatedAt", new Date()] },
      } }],
      { returnDocument: "after" },
    );
    return respondWithCrop(res, crop);
  });

  router.use((error, _req, res, next) => {
    if (error instanceof CropInputError) return res.status(400).json({ success: false, message: error.message });
    if (error.code === 11000) return res.status(409).json({ success: false, message: "A crop with that slug already exists." });
    if (error.code === 121) return res.status(400).json({ success: false, message: "Crop data does not match the catalog requirements." });
    return next(error);
  });

  return router;
}
