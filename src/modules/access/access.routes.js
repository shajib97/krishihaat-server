import { Router } from "express";
import { createJwtAuthenticator, requireRole, requireVerifiedOperator } from "../../middlewares/authorization.js";

function permissionsFor({ role, operatorVerified }) {
  const permissions = ["profile:read-own"];
  if (role === "buyer") {
    permissions.push("preorder:create", "order:read-own");
  } else if (role === "operator") {
    permissions.push("operator:read-own");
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

export function createAccessRouter({ auth, db }) {
  const router = Router();
  const authenticate = createJwtAuthenticator({ auth, db });

  router.get("/account", authenticate, (req, res) => {
    res.json({ success: true, user: req.auth.user });
  });

  // All business routes mounted inside these routers will inherit their role guard.
  const buyer = Router();
  buyer.get("/access", accessResponse);
  router.use("/buyer", authenticate, requireRole("buyer"), buyer);

  const operator = Router();
  operator.get("/access", accessResponse);
  operator.get("/verified-access", requireVerifiedOperator, accessResponse);
  router.use("/operator", authenticate, requireRole("operator"), operator);

  const admin = Router();
  admin.get("/access", accessResponse);
  router.use("/admin", authenticate, requireRole("admin"), admin);

  return router;
}
