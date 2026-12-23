import { Router } from "express";
import { verifyToken } from "../../middlewares/verifyToken.js";
import { verifyUser, verifyOperator, verifyVerifiedOperator } from "../../middlewares/verifyRole.js";
import * as aiController from "./ai.controller.js";

const router = Router();

// The Gemini key stays on this server; the client only calls these routes.
router.get("/ai/status", aiController.getStatus);
router.post("/ai/assistant", verifyToken, verifyUser, aiController.ask);
router.post("/ai/operator-assistant", verifyToken, verifyOperator, aiController.ask);
router.post("/ai/batch-description", verifyToken, verifyVerifiedOperator, aiController.writeDescription);

export default router;
