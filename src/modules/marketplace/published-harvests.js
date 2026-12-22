import { COLLECTIONS } from "../../config/domain-models.js";

function startOfBangladeshDay() {
  const offset = 6 * 3600000;
  const localDay = new Date(Date.now() + offset).toISOString().slice(0, 10);
  return new Date(Date.parse(localDay + "T00:00:00.000Z") - offset);
}

// Every public harvest read uses the same eligibility check. The account lookup
// projects only its identifier, never private Better Auth or farm review data.
// includeSoldOut lets the catalog display open batches with zero stock so
// buyers see a Sold Out badge instead of a missing listing.
export function publishedHarvests({ slug, includeSoldOut = false, includeRatings = false } = {}) {
  const match = {
    ...(slug ? { slug } : {}),
    status: "open",
    expectedHarvestAt: { $gte: startOfBangladeshDay() },
  };
  if (!includeSoldOut) match.availableQuantityGrams = { $gt: 0 };

  return [
    { $match: match },
    { $lookup: {
      from: COLLECTIONS.crops, localField: "cropId", foreignField: "_id",
      pipeline: [
        { $match: { status: "active" } },
        { $project: { slug: 1, name: 1, category: 1, description: 1, imageUrl: 1, season: 1 } },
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
      pipeline: [{ $match: { role: "operator", operatorVerified: true } }, { $project: { _id: 1, name: 1 } }],
      as: "verifiedAccount",
    } },
    { $match: { "verifiedAccount.0": { $exists: true } } },
    { $set: { operatorName: { $first: "$verifiedAccount.name" } } },
    ...(includeRatings ? [
      { $lookup: {
        from: COLLECTIONS.reviews, localField: "_id", foreignField: "batchId",
        pipeline: [{ $group: { _id: null, ratingAverage: { $avg: "$rating" }, reviewCount: { $sum: 1 } } }],
        as: "reviewSummary",
      } },
      { $lookup: {
        from: COLLECTIONS.reviews, localField: "operatorId", foreignField: "operatorId",
        pipeline: [{ $group: { _id: null, farmRatingAverage: { $avg: "$rating" }, farmReviewCount: { $sum: 1 } } }],
        as: "farmReviewSummary",
      } },
      { $set: {
        ratingAverage: { $round: [{ $ifNull: [{ $first: "$reviewSummary.ratingAverage" }, 0] }, 1] },
        reviewCount: { $ifNull: [{ $first: "$reviewSummary.reviewCount" }, 0] },
        farmRatingAverage: { $round: [{ $ifNull: [{ $first: "$farmReviewSummary.farmRatingAverage" }, 0] }, 1] },
        farmReviewCount: { $ifNull: [{ $first: "$farmReviewSummary.farmReviewCount" }, 0] },
      } },
    ] : []),
    { $project: {
      slug: 1, title: 1, imageUrl: 1, cropId: 1, operatorId: 1, operatorName: 1, crop: 1, farm: 1, district: 1, expectedHarvestAt: 1, availableQuantityGrams: 1,
      priceMinorPerKg: 1, minimumOrderGrams: 1, deliveryFeeMinor: 1, totalQuantityGrams: 1, currency: 1, description: 1, createdAt: 1, updatedAt: 1,
      ...(includeRatings ? { ratingAverage: 1, reviewCount: 1, farmRatingAverage: 1, farmReviewCount: 1 } : {}),
    } },
  ];
}
