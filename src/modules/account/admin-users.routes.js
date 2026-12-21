import { Router } from "express";
import { COLLECTIONS } from "../../config/domain-models.js";
import { roles } from "../../config/jwt.js";

const PAGE_SIZE = 20;

export function createAdminUserRouter({ db }) {
  const router = Router();
  router.get("/", async (req, res) => {
    const { role, page: rawPage = "1", q } = req.query;
    if (Object.keys(req.query).some(key => !["role", "page", "q"].includes(key)) ||
        typeof rawPage !== "string" || !/^[1-9]\d{0,5}$/.test(rawPage) ||
        (role !== undefined && !roles.includes(role)) ||
        (q !== undefined && (typeof q !== "string" || q.length > 100 || /[\x00-\x1f\x7f]/.test(q)))) {
      return res.status(400).json({ success: false, message: "Invalid user filter or page." });
    }
    const filter = {};
    if (role) filter.role = role;
    const query = q?.trim();
    if (query) {
      const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      filter.$or = [{ name: literal }, { email: literal }];
    }
    const users = db.collection("user");
    const total = await users.countDocuments(filter);
    const totalPages = Math.ceil(total / PAGE_SIZE);
    const page = Math.min(Number(rawPage), Math.max(1, totalPages));
    const records = await users.aggregate([
      { $match: filter },
      { $sort: { createdAt: -1, _id: 1 } },
      { $skip: (page - 1) * PAGE_SIZE },
      { $limit: PAGE_SIZE },
      { $project: { name: 1, email: 1, image: 1, role: 1, district: 1, operatorVerified: 1, createdAt: 1 } },
      { $set: { userId: { $toString: "$_id" } } },
      { $lookup: {
        from: COLLECTIONS.operators, localField: "userId", foreignField: "userId",
        pipeline: [{ $project: { farmName: 1, district: 1, status: 1 } }], as: "profiles",
      } },
      { $set: { profile: { $first: "$profiles" } } },
      { $project: {
        _id: 0, id: "$userId", name: 1, email: 1, role: 1,
        image: { $ifNull: ["$image", null] },
        district: { $ifNull: ["$profile.district", { $ifNull: ["$district", null] }] },
        createdAt: { $ifNull: ["$createdAt", null] },
        operatorVerified: { $eq: ["$operatorVerified", true] },
        application: { $cond: [
          { $and: [{ $eq: ["$role", "operator"] }, { $ne: [{ $ifNull: ["$profile._id", null] }, null] }] },
          { id: { $toString: "$profile._id" }, farmName: "$profile.farmName", status: "$profile.status" },
          null,
        ] },
      } },
    ]).toArray();
    return res.json({ success: true, users: records, pagination: { page, limit: PAGE_SIZE, total, totalPages } });
  });
  return router;
}
