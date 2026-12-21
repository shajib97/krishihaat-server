import { Router } from "express";
import { COLLECTIONS, cropCategories } from "../../config/domain-models.js";
import { MarketplaceInputError, parseHarvestSlug, parseMarketplaceQuery } from "./marketplace-validation.js";

function startOfBangladeshDay() {
  const offset = 6 * 3600000;
  const localDay = new Date(Date.now() + offset).toISOString().slice(0, 10);
  return new Date(Date.parse(localDay + "T00:00:00.000Z") - offset);
}

function paginationFor(page, limit, total) {
  const totalPages = Math.ceil(total / limit);
  return { page: Math.min(page, Math.max(1, totalPages)), limit, total, totalPages };
}

function publicCrop(crop) {
  return {
    id: crop._id.toString(),
    slug: crop.slug,
    name: crop.name,
    category: crop.category,
    description: crop.description,
    imageUrl: crop.imageUrl ?? null,
  };
}

function publicHarvest(batch) {
  return {
    id: batch._id.toString(),
    slug: batch.slug,
    crop: publicCrop(batch.crop),
    farmName: batch.farm.farmName,
    district: batch.district,
    expectedHarvestAt: batch.expectedHarvestAt.toISOString(),
    availableQuantityGrams: batch.availableQuantityGrams,
    priceMinorPerKg: batch.priceMinorPerKg,
    currency: batch.currency,
    description: batch.description ?? null,
  };
}

// Every public harvest read uses the same eligibility check. The account lookup
// projects only its identifier, never private Better Auth or farm review data.
function publishedHarvests(filter = {}) {
  return [
    { $match: {
      ...filter,
      status: "open",
      availableQuantityGrams: { $gt: 0 },
      expectedHarvestAt: { $gte: startOfBangladeshDay() },
    } },
    { $lookup: {
      from: COLLECTIONS.crops, localField: "cropId", foreignField: "_id",
      pipeline: [
        { $match: { status: "active" } },
        { $project: { slug: 1, name: 1, category: 1, description: 1, imageUrl: 1 } },
      ],
      as: "crop",
    } },
    { $unwind: "$crop" },
    { $lookup: {
      from: COLLECTIONS.operators, localField: "operatorId", foreignField: "userId",
      pipeline: [
        { $match: { status: "verified" } },
        { $project: { farmName: 1, _id: 0 } },
      ],
      as: "farm",
    } },
    { $unwind: "$farm" },
    { $set: {
      accountIds: ["$operatorId", { $convert: { input: "$operatorId", to: "objectId", onError: "$operatorId", onNull: "$operatorId" } }],
    } },
    { $lookup: {
      from: "user", localField: "accountIds", foreignField: "_id",
      pipeline: [{ $match: { role: "operator", operatorVerified: true } }, { $project: { _id: 1 } }],
      as: "verifiedAccount",
    } },
    { $match: { "verifiedAccount.0": { $exists: true } } },
    { $project: {
      slug: 1, cropId: 1, crop: 1, farm: 1, district: 1, expectedHarvestAt: 1, availableQuantityGrams: 1,
      priceMinorPerKg: 1, currency: 1, description: 1, createdAt: 1,
    } },
  ];
}

export function createMarketplaceRouter({ db }) {
  const router = Router();
  const crops = db.collection(COLLECTIONS.crops);
  const batches = db.collection(COLLECTIONS.batches);

  router.use((_req, res, next) => {
    // Prices, stock and publication can change after each request.
    res.set("Cache-Control", "no-store");
    next();
  });

  router.get("/crops", async (req, res) => {
    const { baseFilter, page, limit } = parseMarketplaceQuery(req.query, { crops: true });
    const filter = { ...baseFilter, status: "active" };
    const pagination = paginationFor(page, limit, await crops.countDocuments(filter));
    const records = await crops.find(filter).sort({ name: 1, _id: 1 })
      .skip((pagination.page - 1) * limit).limit(limit).toArray();
    return res.json({ success: true, crops: records.map(publicCrop), pagination });
  });

  router.get("/harvests", async (req, res) => {
    const { baseFilter, joinedFilter, sort, page, limit } = parseMarketplaceQuery(req.query);
    const matching = [{ $match: baseFilter }, { $match: joinedFilter }];
    // Build the available district choices from the complete public directory
    // so narrowing one filter cannot make the other choices disappear.
    const [result] = await batches.aggregate([
      ...publishedHarvests(),
      { $facet: {
        rows: [...matching, { $sort: sort }, { $skip: (page - 1) * limit }, { $limit: limit }],
        total: [...matching, { $count: "count" }],
        districts: [{ $group: { _id: "$district" } }, { $sort: { _id: 1 } }, { $limit: 200 }],
      } },
    ]).toArray();
    const pagination = paginationFor(page, limit, result?.total[0]?.count ?? 0);
    let records = result?.rows ?? [];
    if (pagination.total > 0 && pagination.page !== page) {
      records = await batches.aggregate([
        ...publishedHarvests(), ...matching, { $sort: sort },
        { $skip: (pagination.page - 1) * limit }, { $limit: limit },
      ]).toArray();
    }
    return res.json({
      success: true,
      harvests: records.map(publicHarvest),
      pagination,
      filters: { categories: cropCategories, districts: (result?.districts ?? []).map((district) => district._id) },
    });
  });

  router.get("/harvests/:slug", async (req, res) => {
    const slug = parseHarvestSlug(req.params.slug);
    if (Object.keys(req.query).length) throw new MarketplaceInputError("Unsupported harvest detail filter.");
    const batch = await batches.aggregate([...publishedHarvests({ slug }), { $limit: 1 }]).next();
    if (!batch) throw new MarketplaceInputError("Harvest listing not found.", 404);
    return res.json({ success: true, harvest: publicHarvest(batch) });
  });

  router.use((error, _req, res, next) => {
    if (error instanceof MarketplaceInputError) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    return next(error);
  });

  return router;
}
