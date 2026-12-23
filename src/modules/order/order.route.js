import { Router } from "express";
import { verifyToken } from "../../middlewares/verifyToken.js";
import { verifyUser } from "../../middlewares/verifyRole.js";
import * as orderController from "./order.controller.js";

const router = Router();

// Buyers only. Orders are always filtered by the email in the token.
router.post("/orders", verifyToken, verifyUser, orderController.createOrder);
router.get("/orders/my", verifyToken, verifyUser, orderController.getMyOrders);
router.get("/orders/:id", verifyToken, verifyUser, orderController.getMyOrder);
router.post("/orders/:id/pay", verifyToken, verifyUser, orderController.payOrder);
router.post("/orders/:id/review", verifyToken, verifyUser, orderController.reviewOrder);

export default router;
