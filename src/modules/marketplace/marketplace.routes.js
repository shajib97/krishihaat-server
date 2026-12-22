import { Router } from "express";
import { batchTerms } from "../batches/batch-terms.js";
import { COLLECTIONS, cropCategories } from "../../config/domain-models.js";
import { normalizeCropCategory } from "../../config/crop-categories.js";
import { MarketplaceInputError, parseHarvestSlug, parseMarketplaceQuery } from "./marketplace-validation.js";
import { publishedHarvests } from "./published-harvests.js";
import { createPublicReviewRouter } from "../reviews/review.routes.js";

function paginationFor(page, limit, total) {
  const totalPages = Math.ceil(total / limit);
  return { page: Math.min(page, Math.max(1, totalPages)), limit, total, totalPages };
}

function publicCrop(crop) {
  return {
    id: crop._id.toString(),
    slug: crop.slug,
    name: crop.name,
    category: normalizeCropCategory(crop.category),
    season: crop.season ?? null,
    description: crop.description,
    imageUrl: crop.imageUrl ?? null,
  };
}

function publicHarvest(batch) {
  return {
    id: batch._id.toString(),
    slug: batch.slug,
    title: batch.title ?? batch.crop.name,
    imageUrl: batch.imageUrl ?? null,
    totalQuantityGrams: batch.totalQuantityGrams,
    crop: publicCrop(batch.crop),
    farmName: batch.farm.farmName,
    operatorName: batch.operatorName ?? null,
    district: batch.district,
    expectedHarvestAt: batch.expectedHarvestAt.toISOString(),
    availableQuantityGrams: batch.availableQuantityGrams,
    priceMinorPerKg: batch.priceMinorPerKg,
    ...batchTerms(batch),
    currency: batch.currency,
    description: batch.description ?? null,
    ratingAverage: batch.ratingAverage ?? 0,
    reviewCount: batch.reviewCount ?? 0,
    farmRatingAverage: batch.farmRatingAverage ?? 0,
    farmReviewCount: batch.farmReviewCount ?? 0,
  };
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

  router.get("/stats", async (_req, res, next) => {
    try {
      const [verifiedFarms, activeCrops, openHarvests, deliveredOrders] = await Promise.all([
        db.collection(COLLECTIONS.operators).countDocuments({ status: "verified" }),
        crops.countDocuments({ status: "active" }),
        batches.countDocuments({ status: "open", availableQuantityGrams: { $gt: 0 } }),
        db.collection(COLLECTIONS.orders).countDocuments({ status: "completed" }),
      ]);
      return res.json({ success: true, stats: { verifiedFarms, activeCrops, openHarvests, deliveredOrders } });
    } catch (error) { return next(error); }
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
      ...publishedHarvests({ includeSoldOut: true, includeRatings: true }),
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
        ...publishedHarvests({ includeSoldOut: true, includeRatings: true }), ...matching, { $sort: sort },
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
    const batch = await batches.aggregate([...publishedHarvests({ slug, includeSoldOut: true, includeRatings: true }), { $limit: 1 }]).next();
    if (!batch) throw new MarketplaceInputError("Harvest listing not found.", 404);
    return res.json({ success: true, harvest: publicHarvest(batch) });
  });

  router.use("/reviews", createPublicReviewRouter({ db }));

  router.use((error, _req, res, next) => {
    if (error instanceof MarketplaceInputError) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    return next(error);
  });

  return router;
}
