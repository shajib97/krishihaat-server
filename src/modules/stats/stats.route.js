import { Router } from "express";
import { verifyToken } from "../../middlewares/verifyToken.js";
import { verifyAdmin, verifyOperator, verifyUser } from "../../middlewares/verifyRole.js";
import * as statsController from "./stats.controller.js";

const router = Router();

router.get("/stats/public", statsController.getPublicStats);
router.get("/user/stats", verifyToken, verifyUser, statsController.getUserStats);
router.get("/operator/stats", verifyToken, verifyOperator, statsController.getOperatorStats);
router.get("/admin/stats", verifyToken, verifyAdmin, statsController.getAdminStats);

export default router;
