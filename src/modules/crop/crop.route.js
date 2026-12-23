import { Router } from "express";
import { verifyToken } from "../../middlewares/verifyToken.js";
import { verifyAdmin } from "../../middlewares/verifyRole.js";
import * as cropController from "./crop.controller.js";

const router = Router();

// Public: active crops (for filters and the Add Batch dropdown).
router.get("/crops", cropController.getActiveCrops);

// Admin: full CRUD.
router.get("/admin/crops", verifyToken, verifyAdmin, cropController.getAllCrops);
router.post("/crops", verifyToken, verifyAdmin, cropController.createCrop);
router.patch("/crops/:id", verifyToken, verifyAdmin, cropController.updateCrop);
router.delete("/crops/:id", verifyToken, verifyAdmin, cropController.deleteCrop);

export default router;
