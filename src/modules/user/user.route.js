import { Router } from "express";
import { verifyToken } from "../../middlewares/verifyToken.js";
import { verifyAdmin } from "../../middlewares/verifyRole.js";
import * as userController from "./user.controller.js";

const router = Router();

// Any logged-in account: profile.
router.get("/account", verifyToken, userController.getMyAccount);
router.patch("/account", verifyToken, userController.updateMyAccount);

// Admin: manage users and verify operators.
router.get("/admin/users", verifyToken, verifyAdmin, userController.getUsers);
router.patch("/admin/users/:id/verify", verifyToken, verifyAdmin, userController.verifyOperatorAccount);

export default router;
