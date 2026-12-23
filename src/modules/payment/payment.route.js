import { Router } from "express";
import { verifyToken } from "../../middlewares/verifyToken.js";
import { verifyAdmin, verifyUser } from "../../middlewares/verifyRole.js";
import * as paymentController from "./payment.controller.js";

const router = Router();

// SSLCommerz callbacks (form posts from the gateway).
router.post("/payment/success", paymentController.gatewayCallback("success"));
router.post("/payment/fail", paymentController.gatewayCallback("fail"));
router.post("/payment/cancel", paymentController.gatewayCallback("cancel"));
router.post("/payment/ipn", paymentController.gatewayCallback("ipn"));

router.get("/payments/my", verifyToken, verifyUser, paymentController.getMyPayments);
router.get("/admin/payments", verifyToken, verifyAdmin, paymentController.getAllPayments);

export default router;
