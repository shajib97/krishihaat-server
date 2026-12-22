import { Router } from "express";
import { COLLECTIONS } from "../../config/domain-models.js";
import { createJwtAuthenticator, requireRole, requireVerifiedOperator } from "../../middlewares/authorization.js";
import { normalizeProfileFields, normalizeProfileImage, ProfileInputError } from "../account/profile.js";
import { accountProjection, normalizeDisplayName, toAccountUser } from "../account/account.js";
import { createAssistantRouter } from "../ai/assistant.routes.js";
import { createOperatorCopyRouter } from "../ai/copy.routes.js";
import { createHarvestCopyGenerator } from "../ai/gemini.js";
import { createAdminUserRouter } from "../account/admin-users.routes.js";
import { createAdminCropRouter } from "../crops/crop.routes.js";
import { createAdminBatchRouter, createOperatorBatchRouter } from "../batches/batch.routes.js";
import { createBuyerOrderRouter } from "../orders/order.routes.js";
import { createBuyerReviewRouter } from "../reviews/review.routes.js";
import { createAdminOperatorRouter, createOperatorApplicationRouter } from "../operators/operator.routes.js";

import { createBuyerPaymentRouter } from "../payments/payment.routes.js";

import { createDashboardRouter, createPaymentHistoryRouter } from "../dashboard/dashboard.routes.js";

function permissionsFor({ role, operatorVerified }) {
  const permissions = ["profile:read-own", "profile:update-own"];
  if (role === "buyer") {
    permissions.push("preorder:create", "order:read-own");
  } else if (role === "operator") {
    permissions.push("operator:read-own", "operator:apply");
    if (operatorVerified) permissions.push("harvest:manage-own", "order:fulfill-own");
  } else if (role === "admin") {
    permissions.push("crop:manage", "operator:verify", "order:read-all", "analytics:read");
  }
  return permissions;
}

function accessResponse(req, res) {
  const { role, operatorVerified } = req.auth.user;
  return res.json({
    success: true,
    role,
    operatorVerified,
    permissions: permissionsFor(req.auth.user),
  });
}

export function createAccessRouter({ auth, db, paymentService, paymentConfig, assistantConfig, assistantGenerator }) {
  const router = Router();
  const authenticate = createJwtAuthenticator({ auth, db });

  async function accountWithFarm(user) {
    if (user.role !== "operator") return user;
    const farm = await db.collection(COLLECTIONS.operators).findOne(
      { userId: user.id }, { projection: { farmName: 1 } },
    );
    return { ...user, farmName: farm?.farmName ?? user.farmName, hasFarmApplication: Boolean(farm) };
  }

  router.get("/account", authenticate, async (req, res) => {
    res.json({ success: true, user: await accountWithFarm(req.auth.user) });
  });
  router.patch("/account", authenticate, async (req, res) => {
    const body = req.body;
    const allowed = ["name", "phone", "district", "address", "image", ...(req.auth.user.role === "operator" ? ["farmName"] : [])];
    if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length ||
        Object.keys(body).some(key => !allowed.includes(key))) {
      return res.status(400).json({ success: false, message: "Provide only supported profile fields." });
    }
    let fields;
    try {
      fields = normalizeProfileFields(body);
      if (Object.hasOwn(body, "farmName") && await db.collection(COLLECTIONS.operators).findOne({ userId: req.auth.user.id }, { projection: { _id: 1 } })) {
        return res.status(409).json({ success: false, message: "Update farm details through the farm verification application." });
      }
      if (Object.hasOwn(body, "name")) {
        const name = normalizeDisplayName(body.name);
        if (!name) throw new ProfileInputError("Enter a valid name of up to 100 characters.");
        fields.name = name;
      }
      if (Object.hasOwn(body, "image")) fields.image = normalizeProfileImage(body.image);
    } catch (error) {
      if (error instanceof ProfileInputError) return res.status(400).json({ success: false, message: error.message });
      throw error;
    }
    const user = await db.collection("user").findOneAndUpdate(
      { _id: req.auth.userId },
      { $set: { ...fields, updatedAt: new Date() } },
      { projection: accountProjection, returnDocument: "after" },
    );
    if (!user) {
      return res.status(401).json({ success: false, message: "Account not found" });
    }
    return res.json({ success: true, user: await accountWithFarm(toAccountUser(user)) });
  });

  // All business routes mounted inside these routers will inherit their role guard.
  const assistant = createAssistantRouter({ db, config: assistantConfig, generate: assistantGenerator });
  const buyer = Router();
  buyer.get("/access", accessResponse);
  buyer.use("/assistant", assistant);
  buyer.use("/dashboard", createDashboardRouter({ db, role: "buyer" }));
  buyer.use("/payment-history", createPaymentHistoryRouter({ db, role: "buyer" }));
  buyer.use("/orders", createBuyerOrderRouter({ db }));
  buyer.use("/reviews", createBuyerReviewRouter({ db }));
  if (paymentService) buyer.use("/payments", createBuyerPaymentRouter({ service: paymentService, config: paymentConfig }));
  router.use("/buyer", authenticate, requireRole("buyer"), buyer);

  const operator = Router();
  operator.get("/access", accessResponse);
  operator.use("/assistant/copy", requireVerifiedOperator, createOperatorCopyRouter({
    db, generate: createHarvestCopyGenerator(assistantConfig),
  }));
  operator.use("/assistant", assistant);
  operator.use("/dashboard", createDashboardRouter({ db, role: "operator" }));
  operator.get("/verified-access", requireVerifiedOperator, accessResponse);
  operator.use("/application", createOperatorApplicationRouter({ db }));
  operator.use("/batches", requireVerifiedOperator, createOperatorBatchRouter({ db }));
  router.use("/operator", authenticate, requireRole("operator"), operator);

  const admin = Router();
  admin.get("/access", accessResponse);
  admin.use("/dashboard", createDashboardRouter({ db, role: "admin" }));
  admin.use("/transactions", createPaymentHistoryRouter({ db, role: "admin" }));
  admin.use("/users", createAdminUserRouter({ db }));
  admin.use("/batches", createAdminBatchRouter({ db }));
  admin.use("/crops", createAdminCropRouter({ db }));
  admin.use("/operators", createAdminOperatorRouter({ db }));
  router.use("/admin", authenticate, requireRole("admin"), admin);

  return router;
}
