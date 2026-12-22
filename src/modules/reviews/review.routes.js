import { Router } from "express";
import { ObjectId } from "mongodb";
import { COLLECTIONS } from "../../config/domain-models.js";

export class ReviewInputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function objectId(value, label) {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) {
    throw new ReviewInputError("Invalid " + label + ".");
  }
  return new ObjectId(value);
}

export function createBuyerReviewRouter({ db }) {
  const router = Router();
  const reviews = db.collection(COLLECTIONS.reviews);
  const orders = db.collection(COLLECTIONS.orders);

  router.get("/", async (req, res, next) => {
    try {
      const rows = await reviews.find({ buyerId: req.auth.user.id })
        .sort({ createdAt: -1, _id: -1 }).limit(50)
        .project({ _id: 1, orderId: 1, batchId: 1, rating: 1, comment: 1, createdAt: 1 }).toArray();
      return res.json({ success: true, reviews: rows });
    } catch (error) { return next(error); }
  });

  router.post("/", async (req, res, next) => {
    try {
      const body = req.body;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new ReviewInputError("Provide a rating and a short review.");
      }
      const orderId = objectId(body.orderId, "order ID.");
      const rating = body.rating;
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        throw new ReviewInputError("Choose a rating between 1 and 5 stars.");
      }
      const comment = typeof body.comment === "string" ? body.comment.trim() : "";
      if (!comment || comment.length > 500 || /[\x00-\x1f\x7f]/.test(comment)) {
        throw new ReviewInputError("Write a review of up to 500 characters.");
      }
      const order = await orders.findOne({ _id: orderId, buyerId: req.auth.user.id });
      if (!order) throw new ReviewInputError("Order not found.", 404);
      if (order.status !== "completed") {
        throw new ReviewInputError("You can review a harvest only after it has been delivered.", 409);
      }
      const now = new Date();
      const record = {
        _id: new ObjectId(), orderId, batchId: order.batchId, operatorId: order.operatorId, buyerId: req.auth.user.id,
        buyerName: req.auth.user.name, rating, comment, createdAt: now, updatedAt: now,
      };
      try {
        await reviews.insertOne(record);
      } catch (error) {
        if (error.code === 11000) throw new ReviewInputError("You have already reviewed this order.", 409);
        throw error;
      }
      return res.status(201).json({ success: true, review: record });
    } catch (error) {
      if (error instanceof ReviewInputError) {
        return res.status(error.status).json({ success: false, message: error.message });
      }
      return next(error);
    }
  });

  return router;
}

export function createPublicReviewRouter({ db }) {
  const router = Router();
  const reviews = db.collection(COLLECTIONS.reviews);
  const orders = db.collection(COLLECTIONS.orders);

  router.get("/farm/:operatorId", async (req, res, next) => {
    try {
      const operatorId = req.params.operatorId;
      if (typeof operatorId !== "string" || !/^[a-f0-9]{24}$/i.test(operatorId)) {
        throw new ReviewInputError("Invalid farm ID.");
      }
      const [summary] = await reviews.aggregate([
        { $match: { operatorId } },
        { $group: { _id: "$operatorId", ratingAverage: { $avg: "$rating" }, reviewCount: { $sum: 1 } } },
      ]).toArray();
      const rows = await reviews.find({ operatorId })
        .sort({ createdAt: -1, _id: -1 }).limit(24)
        .project({ _id: 1, batchId: 1, rating: 1, comment: 1, buyerName: 1, createdAt: 1 }).toArray();
      const cropNames = new Map();
      if (rows.length) {
        const batchIds = [...new Set(rows.map(row => row.batchId))];
        const orderRows = await orders.find({ batchId: { $in: batchIds } })
          .project({ batchId: 1, cropName: 1 }).toArray();
        for (const order of orderRows) cropNames.set(order.batchId.toString(), order.cropName);
      }
      return res.json({
        success: true,
        ratingAverage: summary ? Math.round(summary.ratingAverage * 10) / 10 : 0,
        reviewCount: summary?.reviewCount ?? 0,
        reviews: rows.map(row => ({ ...row, cropName: cropNames.get(row.batchId.toString()) ?? "Harvest" })),
      });
    } catch (error) {
      if (error instanceof ReviewInputError) {
        return res.status(error.status).json({ success: false, message: error.message });
      }
      return next(error);
    }
  });

  router.get("/:batchId", async (req, res, next) => {
    try {
      const batchId = objectId(req.params.batchId, "batch ID.");
      const [summary] = await reviews.aggregate([
        { $match: { batchId } },
        { $group: { _id: "$batchId", ratingAverage: { $avg: "$rating" }, reviewCount: { $sum: 1 } } },
      ]).toArray();
      const rows = await reviews.find({ batchId })
        .sort({ createdAt: -1, _id: -1 }).limit(50)
        .project({ _id: 1, rating: 1, comment: 1, buyerName: 1, createdAt: 1 }).toArray();
      return res.json({
        success: true,
        ratingAverage: summary ? Math.round(summary.ratingAverage * 10) / 10 : 0,
        reviewCount: summary?.reviewCount ?? 0,
        reviews: rows,
      });
    } catch (error) {
      if (error instanceof ReviewInputError) {
        return res.status(error.status).json({ success: false, message: error.message });
      }
      return next(error);
    }
  });

  return router;
}
