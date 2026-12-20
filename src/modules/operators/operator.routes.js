import { Router } from "express";
import { COLLECTIONS } from "../../config/domain-models.js";
import { databaseIds } from "../account/account.js";
import { OperatorInputError, parseApplicationBody, parseApplicationId, parseOperatorQuery, parseReviewBody } from "./operator-validation.js";

function applicationResponse(application, includeReviewer = false) {
  return {
    id: application._id.toString(),
    userId: application.userId,
    farmName: application.farmName,
    district: application.district,
    contactPhone: application.contactPhone ?? null,
    address: application.address ?? null,
    description: application.description ?? null,
    status: application.status,
    reviewNote: application.reviewNote ?? null,
    reviewedAt: application.reviewedAt?.toISOString() ?? null,
    ...(includeReviewer ? { reviewedBy: application.reviewedBy ?? null } : {}),
    createdAt: application.createdAt.toISOString(),
    updatedAt: application.updatedAt.toISOString(),
  };
}

function adminApplicationResponse(application) {
  const account = application.account;
  return {
    ...applicationResponse(application, true),
    account: account ? {
      id: account._id.toString(),
      name: account.name,
      email: account.email,
      emailVerified: account.emailVerified === true,
      operatorVerified: account.operatorVerified === true,
    } : null,
  };
}

const accountLookup = [
  { $set: {
    accountLookupIds: ["$userId", { $convert: { input: "$userId", to: "objectId", onError: "$userId", onNull: "$userId" } }],
  } },
  { $lookup: {
    from: "user",
    localField: "accountLookupIds",
    foreignField: "_id",
    pipeline: [
      { $match: { role: "operator" } },
      { $project: { name: 1, email: 1, emailVerified: 1, operatorVerified: 1 } },
    ],
    as: "accounts",
  } },
  { $set: { account: { $arrayElemAt: ["$accounts", 0] } } },
  { $unset: ["accounts", "accountLookupIds"] },
];

function transaction(db, callback) {
  return db.client.withSession((session) => session.withTransaction(
    () => callback(session),
    { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" }, readPreference: "primary" },
  ));
}

function nextUpdatedAt(application) {
  return new Date(Math.max(Date.now(), application.updatedAt.getTime() + 1));
}

async function setVerification(db, userId, verified, updatedAt, session) {
  const user = await db.collection("user").findOneAndUpdate(
    { _id: { $in: databaseIds(userId) }, role: "operator" },
    { $set: { operatorVerified: verified, updatedAt } },
    { session, returnDocument: "after", projection: { name: 1, email: 1, emailVerified: 1, operatorVerified: 1 } },
  );
  if (!user) throw new OperatorInputError("The linked operator account is no longer available.", 409);
  return user;
}

function errorResponse(error, _req, res, next) {
  if (error instanceof OperatorInputError) return res.status(error.status).json({ success: false, message: error.message });
  if (error.code === 11000) return res.status(409).json({ success: false, message: "An application already exists for your account." });
  if (error.code === 121) return res.status(400).json({ success: false, message: "Application data does not match the required fields." });
  if (error.code === 20) return res.status(503).json({ success: false, message: "Operator updates require MongoDB transaction support." });
  return next(error);
}

export function createOperatorApplicationRouter({ db }) {
  const router = Router();
  const profiles = db.collection(COLLECTIONS.operators);

  router.get("/", async (req, res) => {
    const application = await profiles.findOne({ userId: req.auth.user.id });
    return res.json({ success: true, application: application ? applicationResponse(application) : null });
  });

  router.post("/", async (req, res) => {
    const values = parseApplicationBody(req.body);
    const userId = req.auth.user.id;
    const application = await transaction(db, async (session) => {
      const now = new Date();
      const fields = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null));
      const record = { ...fields, userId, status: "pending", createdAt: now, updatedAt: now };
      const { insertedId } = await profiles.insertOne(record, { session });
      await setVerification(db, userId, false, now, session);
      return { ...record, _id: insertedId };
    });
    return res.status(201).json({ success: true, application: applicationResponse(application) });
  });

  router.patch("/", async (req, res) => {
    const values = parseApplicationBody(req.body, { partial: true });
    const userId = req.auth.user.id;
    const application = await transaction(db, async (session) => {
      const existing = await profiles.findOne({ userId }, { session });
      if (!existing) throw new OperatorInputError("Submit an application first.", 404);
      if (existing.status === "verified") {
        throw new OperatorInputError("A verified application must be reopened by an administrator before changes.", 409);
      }
      const updatedAt = nextUpdatedAt(existing);
      const set = { status: "pending", updatedAt };
      const unset = { reviewedBy: "", reviewedAt: "", reviewNote: "" };
      for (const [field, value] of Object.entries(values)) {
        if (value === null) unset[field] = "";
        else set[field] = value;
      }
      const updated = await profiles.findOneAndUpdate(
        { _id: existing._id },
        { $set: set, $unset: unset },
        { session, returnDocument: "after" },
      );
      await setVerification(db, userId, false, updatedAt, session);
      return updated;
    });
    return res.json({ success: true, application: applicationResponse(application) });
  });

  router.use(errorResponse);
  return router;
}

export function createAdminOperatorRouter({ db }) {
  const router = Router();
  const profiles = db.collection(COLLECTIONS.operators);

  router.get("/", async (req, res) => {
    const { filter, page: requestedPage, limit } = parseOperatorQuery(req.query);
    const [matching, counts] = await Promise.all([
      profiles.aggregate([...accountLookup, { $match: filter }, { $count: "count" }]).toArray(),
      profiles.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
    ]);
    const total = matching[0]?.count ?? 0;
    const totalPages = Math.ceil(total / limit);
    const page = Math.min(requestedPage, Math.max(1, totalPages));
    const records = await profiles.aggregate([
      ...accountLookup, { $match: filter }, { $sort: { updatedAt: -1, _id: 1 } },
      { $skip: (page - 1) * limit }, { $limit: limit },
    ]).toArray();
    const summary = { total: 0, pending: 0, verified: 0, rejected: 0 };
    for (const entry of counts) {
      summary[entry._id] = entry.count;
      summary.total += entry.count;
    }
    return res.json({
      success: true,
      applications: records.map(adminApplicationResponse),
      pagination: { page, limit, total, totalPages },
      summary,
    });
  });

  router.get("/:id", async (req, res) => {
    const record = await profiles.aggregate([
      { $match: { _id: parseApplicationId(req.params.id) } },
      ...accountLookup,
    ]).next();
    if (!record) throw new OperatorInputError("Application not found.", 404);
    return res.json({ success: true, application: adminApplicationResponse(record) });
  });

  router.patch("/:id/review", async (req, res) => {
    const id = parseApplicationId(req.params.id);
    const { status, reviewNote, expectedUpdatedAt } = parseReviewBody(req.body);
    const record = await transaction(db, async (session) => {
      const application = await profiles.findOne({ _id: id }, { session });
      if (!application) throw new OperatorInputError("Application not found.", 404);
      if (application.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
        throw new OperatorInputError("This application has changed. Refresh it before reviewing.", 409);
      }
      const updatedAt = nextUpdatedAt(application);
      const account = await setVerification(db, application.userId, status === "verified", updatedAt, session);
      const update = { $set: { status, updatedAt, reviewedAt: updatedAt, reviewedBy: req.auth.user.id } };
      if (reviewNote) update.$set.reviewNote = reviewNote;
      else update.$unset = { reviewNote: "" };
      const updated = await profiles.findOneAndUpdate({ _id: id }, update, { session, returnDocument: "after" });
      return { ...updated, account };
    });
    return res.json({ success: true, application: adminApplicationResponse(record) });
  });

  router.use(errorResponse);
  return router;
}
