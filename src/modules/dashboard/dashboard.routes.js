import { Router } from "express";
import { COLLECTIONS } from "../../config/domain-models.js";
import { legacyCropCategories } from "../../config/crop-categories.js";

const activeStatuses = ["confirmed", "awaiting_harvest", "ready_for_collection", "out_for_delivery"];
const purchasedStatuses = [...activeStatuses, "completed"];
const paymentStatuses = ["pending", "succeeded", "failed", "cancelled"];

function countIf(condition) {
  return { $sum: { $cond: [condition, 1, 0] } };
}

function paymentsFor(scope) {
  return [
    { $match: scope },
    { $lookup: { from: COLLECTIONS.payments, localField: "_id", foreignField: "orderId", as: "payment" } },
    { $unwind: "$payment" },
  ];
}

async function paymentTotal(db, scope) {
  const [result] = await db.collection(COLLECTIONS.orders).aggregate([
    ...paymentsFor(scope),
    { $match: { "payment.status": "succeeded" } },
    { $group: { _id: null, total: { $sum: "$payment.amountMinor" } } },
  ]).toArray();
  return result?.total ?? 0;
}

async function orderStats(db, scope) {
  const [result] = await db.collection(COLLECTIONS.orders).aggregate([
    { $match: scope },
    { $group: {
      _id: null,
      totalOrders: { $sum: 1 },
      activeOrders: countIf({ $in: ["$status", activeStatuses] }),
      purchasedGrams: { $sum: { $cond: [{ $in: ["$status", purchasedStatuses] }, "$quantityGrams", 0] } },
    } },
    { $project: { _id: 0 } },
  ]).toArray();
  return result ?? { totalOrders: 0, activeOrders: 0, purchasedGrams: 0 };
}

async function batchStats(db, scope) {
  const [result] = await db.collection(COLLECTIONS.batches).aggregate([
    { $match: scope },
    { $group: { _id: null, totalBatches: { $sum: 1 }, openBatches: countIf({ $eq: ["$status", "open"] }) } },
    { $project: { _id: 0 } },
  ]).toArray();
  return result ?? { totalBatches: 0, openBatches: 0 };
}

async function revenueChart(db, scope) {
  return db.collection(COLLECTIONS.orders).aggregate([
    ...paymentsFor(scope),
    { $match: { "payment.status": "succeeded" } },
    { $lookup: { from: COLLECTIONS.crops, localField: "cropId", foreignField: "_id", as: "crop" } },
    { $set: { category: { $ifNull: [{ $first: "$crop.category" }, "Other"] } } },
    { $group: {
      _id: { $switch: { branches: Object.entries(legacyCropCategories).map(([previous, category]) => ({
        case: { $eq: ["$category", previous] }, then: category,
      })), default: "$category" } },
      amountMinor: { $sum: "$payment.amountMinor" },
    } },
    { $project: { _id: 0, label: "$_id", amountMinor: 1 } },
    { $sort: { amountMinor: -1, label: 1 } },
  ]).toArray();
}

export function createDashboardRouter({ db, role }) {
  const router = Router();
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.get("/", async (req, res) => {
    const scope = role === "buyer" ? { buyerId: req.auth.user.id }
      : role === "operator" ? { operatorId: req.auth.user.id } : {};
    if (role === "buyer") {
      const [orders, totalSpentMinor] = await Promise.all([orderStats(db, scope), paymentTotal(db, scope)]);
      return res.json({ success: true, stats: { ...orders, totalSpentMinor }, chart: [] });
    }
    const [batches, revenueMinor, chart] = await Promise.all([
      batchStats(db, scope), paymentTotal(db, scope), revenueChart(db, scope),
    ]);
    if (role === "operator") {
      const { purchasedGrams } = await orderStats(db, scope);
      return res.json({ success: true, stats: { ...batches, purchasedGrams, revenueMinor }, chart });
    }
    const [totalUsers, totalOperators, pendingOperators] = await Promise.all([
      db.collection("user").countDocuments({}),
      db.collection("user").countDocuments({ role: "operator" }),
      db.collection(COLLECTIONS.operators).countDocuments({ status: "pending" }),
    ]);
    return res.json({ success: true, stats: { ...batches, totalUsers, totalOperators, pendingOperators, revenueMinor }, chart });
  });
  return router;
}

export function createPaymentHistoryRouter({ db, role }) {
  const router = Router();
  router.get("/", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const { status, page: rawPage = "1" } = req.query;
    if (typeof rawPage !== "string" || !/^[1-9]\d{0,5}$/.test(rawPage) ||
        (status !== undefined && !paymentStatuses.includes(status))) {
      return res.status(400).json({ success: false, message: "Invalid payment status or page." });
    }
    const page = Number(rawPage);
    const limit = 20;
    const scope = role === "buyer" ? { buyerId: req.auth.user.id } : {};
    const admin = role === "admin";
    const [result, revenueMinor] = await Promise.all([
      db.collection(COLLECTIONS.orders).aggregate([
        ...paymentsFor(scope),
        ...(status ? [{ $match: { "payment.status": status } }] : []),
        { $sort: { "payment.createdAt": -1, "payment._id": -1 } },
        { $facet: {
          rows: [
            { $skip: (page - 1) * limit },
            { $limit: limit },
            { $lookup: { from: COLLECTIONS.refunds, localField: "payment._id", foreignField: "paymentId", as: "refund" } },
            ...(admin ? [
              { $lookup: { from: COLLECTIONS.operators, localField: "operatorId", foreignField: "userId", as: "farm" } },
            ] : []),
            { $project: {
              _id: 0,
              id: { $toString: "$payment._id" },
              orderId: { $toString: "$_id" },
              orderNumber: 1, cropName: 1,
              provider: "$payment.provider", merchantReference: "$payment.merchantReference",
              transactionId: { $ifNull: ["$payment.providerTransactionId", null] },
              status: "$payment.status", amountMinor: "$payment.amountMinor",
              createdAt: "$payment.createdAt", refundStatus: { $ifNull: [{ $first: "$refund.status" }, null] },
              ...(admin ? { buyer: "$fulfillment.contactName", operator: { $ifNull: [{ $first: "$farm.farmName" }, "$operatorId"] } } : {}),
            } },
          ],
          count: [{ $count: "total" }],
        } },
      ]).next(),
      paymentTotal(db, scope),
    ]);
    const total = result?.count[0]?.total ?? 0;
    return res.json({
      success: true, payments: result?.rows ?? [], revenueMinor,
      pagination: { page, total, totalPages: Math.ceil(total / limit) },
    });
  });
  return router;
}
