import { Router } from "express";
import { verifyToken } from "../../middlewares/verifyToken.js";
import { verifyAdmin, verifyOperator, verifyVerifiedOperator } from "../../middlewares/verifyRole.js";
import * as batchController from "./batch.controller.js";

const router = Router();

// Public
router.get("/batches", batchController.getBatches);
router.get("/batches/:id", batchController.getBatch);
router.get("/batches/:id/reviews", batchController.getBatchReviews);

// Operator (creating or changing a batch also needs a verified operator)
router.get("/operator/batches", verifyToken, verifyOperator, batchController.getMyBatches);
router.post("/batches", verifyToken, verifyVerifiedOperator, batchController.createBatch);
router.patch("/batches/:id", verifyToken, verifyVerifiedOperator, batchController.updateBatch);
router.delete("/batches/:id", verifyToken, verifyOperator, batchController.deleteBatch);
router.patch("/batches/:id/status", verifyToken, verifyVerifiedOperator, batchController.updateBatchStatus);
router.get("/batches/:id/orders", verifyToken, verifyOperator, batchController.getBatchOrders);

// Admin
router.get("/admin/batches", verifyToken, verifyAdmin, batchController.getAllBatches);

export default router;
