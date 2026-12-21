import { Router } from "express";
import { OrderInputError, parseOrderId } from "../orders/order-validation.js";
import { GatewayError, verifyStripeWebhook } from "./payment-providers.js";

export function createBuyerPaymentRouter({ service, config }) {
  const router = Router();
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.get("/options", (_req, res) => res.json({ success: true, provider: config.provider ?? null, sandbox: true }));
  router.post("/:orderId/checkout", async (req, res) => {
    const body = req.body ?? {};
    if (typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => key !== "receiptEmail") ||
        (body.receiptEmail !== undefined && typeof body.receiptEmail !== "string")) {
      throw new OrderInputError("Provide only a valid receipt email.");
    }
    const result = await service.createCheckout(parseOrderId(req.params.orderId), req.auth.user, body.receiptEmail);
    return res.json({ success: true, ...result });
  });
  router.get("/:orderId/status", async (req, res) => {
    const result = await service.status(parseOrderId(req.params.orderId), req.auth.user.id);
    return res.json({ success: true, ...result });
  });
  router.use((error, _req, res, next) => {
    if (error instanceof OrderInputError) return res.status(error.status).json({ success: false, message: error.message });
    if (error instanceof GatewayError) return res.status(503).json({ success: false, message: "Payment verification is temporarily unavailable." });
    return next(error);
  });
  return router;
}

export function createPaymentCallbackRouter({ service, config }) {
  const router = Router();
  router.post("/sslcommerz/:action", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!["return", "ipn"].includes(req.params.action)) return res.sendStatus(404);
    let orderId;
    try {
      orderId = await service.callback("sslcommerz", req.body?.tran_id, req.body?.val_id);
    } catch (error) {
      if (!(error instanceof GatewayError)) throw error;
      // IPNs should be retried by the provider if verification is unavailable.
      if (req.params.action === "ipn") return res.sendStatus(503);
    }
    if (req.params.action === "ipn") return res.sendStatus(orderId ? 200 : 404);
    const target = new URL(orderId ? "/payment/result" : "/dashboard/buyer/orders", config.origin);
    if (orderId) target.searchParams.set("orderId", orderId);
    return res.redirect(303, target.href);
  });
  return router;
}

export function stripeWebhookHandler({ service, config }) {
  return async (req, res) => {
    const event = verifyStripeWebhook(req.body, req.headers["stripe-signature"], config.stripe?.webhookSecret);
    if (!event || event.livemode !== false) return res.sendStatus(400);
    if (["checkout.session.completed", "checkout.session.expired", "checkout.session.async_payment_succeeded"].includes(event.type)) {
      await service.stripeEvent(event.data?.object?.id);
    }
    return res.sendStatus(200);
  };
}
