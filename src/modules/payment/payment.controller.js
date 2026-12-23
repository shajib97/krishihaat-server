import * as paymentService from "./payment.service.js";
import { GatewayError } from "./sslcommerz.js";

// SSLCommerz posts here (success_url, fail_url, cancel_url); the buyer is then
// redirected to the client's /payment/success, /payment/fail or /payment/cancel page.
export function gatewayCallback(action) {
  return async (req, res) => {
    res.set("Cache-Control", "no-store");
    const { paymentGateway, clientUrl } = req.app.locals;
    let result = null;
    try {
      result = paymentGateway ? await paymentService.handleGatewayCallback(paymentGateway, action, req.body) : null;
    } catch (error) {
      if (!(error instanceof GatewayError)) throw error;
      if (action === "ipn") return res.sendStatus(503);
    }
    if (action === "ipn") return res.sendStatus(result ? 200 : 404);
    const page = result?.outcome ?? (action === "success" ? "fail" : action);
    const target = new URL(result ? "/payment/" + page : "/dashboard/user/orders", clientUrl);
    if (result) target.searchParams.set("orderId", result.order._id.toString());
    return res.redirect(303, target.href);
  };
}

export async function getMyPayments(req, res) {
  res.json({ success: true, ...await paymentService.listMyPayments(req.user.email, req.query) });
}

export async function getAllPayments(req, res) {
  res.json({ success: true, ...await paymentService.listAllPayments(req.query) });
}
