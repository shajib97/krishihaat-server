import { Batch } from "../batch/batch.model.js";
import { Crop } from "../crop/crop.model.js";
import { Order } from "../order/order.model.js";
import { Payment } from "../payment/payment.model.js";
import { User } from "../user/user.model.js";

// All dashboard numbers come from MongoDB aggregation pipelines ($match, $group, $sum).

export async function buyerStats(email) {
  const [result] = await Order.aggregate([
    { $match: { buyerEmail: email } },
    { $group: {
      _id: null,
      totalOrders: { $sum: 1 },
      activeOrders: { $sum: { $cond: [{ $in: ["$status", ["confirmed", "dispatched"]] }, 1, 0] } },
      totalKg: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$quantityKg", 0] } },
    } },
  ]);
  const [spent] = await Payment.aggregate([
    { $match: { buyerEmail: email, status: "VALID" } },
    { $group: { _id: null, total: { $sum: "$amount" } } },
  ]);
  return {
    totalOrders: result?.totalOrders ?? 0,
    activeOrders: result?.activeOrders ?? 0,
    totalKgPurchased: result?.totalKg ?? 0,
    totalSpent: spent?.total ?? 0,
  };
}

export async function operatorStats(email) {
  const [[batches], [revenue], ordersByStatus] = await Promise.all([
    Batch.aggregate([
      { $match: { operatorEmail: email } },
      { $group: {
        _id: null,
        totalBatches: { $sum: 1 },
        openBatches: { $sum: { $cond: [{ $eq: ["$status", "open"] }, 1, 0] } },
        totalKgSold: { $sum: { $subtract: ["$totalKg", "$availableKg"] } },
      } },
    ]),
    // Sum of valid payments for this operator's batches.
    Payment.aggregate([
      { $match: { operatorEmail: email, status: "VALID" } },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ]),
    Order.aggregate([
      { $match: { operatorEmail: email, paymentStatus: { $ne: "unpaid" } } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
  ]);
  return {
    stats: {
      totalBatches: batches?.totalBatches ?? 0,
      openBatches: batches?.openBatches ?? 0,
      totalKgSold: batches?.totalKgSold ?? 0,
      totalRevenue: revenue?.total ?? 0,
    },
    chart: ordersByStatus.map((row) => ({ label: row._id, value: row.count })),
  };
}

export async function adminStats() {
  const [[users], [batches], [revenue], byCategory] = await Promise.all([
    User.aggregate([
      { $group: {
        _id: null,
        totalUsers: { $sum: 1 },
        totalOperators: { $sum: { $cond: [{ $eq: ["$role", "operator"] }, 1, 0] } },
        pendingOperators: { $sum: { $cond: [{ $and: [{ $eq: ["$role", "operator"] }, { $ne: ["$isVerified", true] }] }, 1, 0] } },
      } },
    ]),
    Batch.aggregate([{ $group: { _id: null, totalBatches: { $sum: 1 } } }]),
    Payment.aggregate([{ $match: { status: "VALID" } }, { $group: { _id: null, total: { $sum: "$amount" } } }]),
    // Chart: revenue by crop category.
    Payment.aggregate([
      { $match: { status: "VALID" } },
      { $lookup: { from: "batches", localField: "batchId", foreignField: "_id", as: "batch" } },
      { $unwind: "$batch" },
      { $group: { _id: "$batch.category", revenue: { $sum: "$amount" }, orders: { $sum: 1 } } },
      { $sort: { revenue: -1 } },
    ]),
  ]);
  return {
    stats: {
      totalUsers: users?.totalUsers ?? 0,
      totalOperators: users?.totalOperators ?? 0,
      pendingOperators: users?.pendingOperators ?? 0,
      totalBatches: batches?.totalBatches ?? 0,
      totalRevenue: revenue?.total ?? 0,
    },
    chart: byCategory.map((row) => ({ label: row._id, value: row.revenue, orders: row.orders })),
  };
}

export async function publicStats() {
  const [verifiedFarms, activeCrops, openBatches, deliveredOrders] = await Promise.all([
    User.countDocuments({ role: "operator", isVerified: true }),
    Crop.countDocuments({ isActive: true }),
    Batch.countDocuments({ status: "open" }),
    Order.countDocuments({ status: "delivered" }),
  ]);
  return { verifiedFarms, activeCrops, openBatches, deliveredOrders };
}
