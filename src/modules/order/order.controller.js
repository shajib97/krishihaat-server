import * as orderService from "./order.service.js";

function paymentContext(req) {
  return { paymentGateway: req.app.locals.paymentGateway, serverUrl: req.app.locals.serverUrl };
}

// The server checks the rules, saves a pending/unpaid order and returns SSLCommerz's GatewayPageURL.
export async function createOrder(req, res) {
  res.status(201).json({ success: true, ...await orderService.createOrder(req.user, req.body, paymentContext(req)) });
}

export async function payOrder(req, res) {
  res.json({ success: true, ...await orderService.payOrder(req.user, req.params.id, paymentContext(req)) });
}

export async function getMyOrders(req, res) {
  res.json({ success: true, ...await orderService.listMyOrders(req.user.email, req.query) });
}

export async function getMyOrder(req, res) {
  res.json({ success: true, ...await orderService.getMyOrder(req.user.email, req.params.id) });
}

export async function reviewOrder(req, res) {
  res.json({ success: true, order: await orderService.reviewOrder(req.user.email, req.params.id, req.body) });
}
