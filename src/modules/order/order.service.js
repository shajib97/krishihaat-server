import mongoose from "mongoose";
import { Order, orderStatuses } from "./order.model.js";
import { Batch } from "../batch/batch.model.js";
import { Payment } from "../payment/payment.model.js";
import { toPayment } from "../payment/payment.service.js";
import { AppError, badRequest, conflict, notFound } from "../../utils/AppError.js";
import { district, objectId, onlyFields, pagination, phone, startOfBangladeshToday, text, wholeNumber } from "../../utils/validate.js";

export function toOrder(order) {
  return {
    id: order._id.toString(),
    batchId: order.batchId.toString(),
    batchTitle: order.batchTitle,
    cropName: order.cropName,
    image: order.image || "",
    harvestDate: new Date(order.harvestDate).toISOString(),
    operatorEmail: order.operatorEmail,
    farmName: order.farmName,
    buyerName: order.buyerName,
    buyerEmail: order.buyerEmail,
    buyerPhone: order.buyerPhone,
    deliveryAddress: order.deliveryAddress,
    deliveryDistrict: order.deliveryDistrict,
    quantityKg: order.quantityKg,
    pricePerKg: order.pricePerKg,
    deliveryCharge: order.deliveryCharge,
    totalAmount: order.totalAmount,
    status: order.status,
    paymentStatus: order.paymentStatus,
    tranId: order.tranId,
    review: order.review ? { rating: order.review.rating, comment: order.review.comment, createdAt: order.review.createdAt.toISOString() } : null,
    createdAt: order.createdAt.toISOString(),
  };
}

function newTranId() {
  return "KH" + new mongoose.Types.ObjectId().toHexString();
}

export function orderTotal(quantityKg, pricePerKg, deliveryCharge) {
  return Math.round((quantityKg * pricePerKg + deliveryCharge) * 100) / 100;
}

// Business rules: an open batch whose harvest date has not passed, and a whole
// number of kg between minOrderKg and availableKg.
export function checkOrderRules(batch, quantityKg, now = Date.now()) {
  if (!batch) throw notFound("Harvest batch not found");
  if (batch.status !== "open") throw conflict("This batch is no longer open for pre-orders.");
  if (new Date(batch.harvestDate) < startOfBangladeshToday(now)) throw conflict("The harvest date has passed; pre-orders are closed.");
  if (batch.availableKg <= 0) throw conflict("This batch is sold out.");
  if (!Number.isInteger(quantityKg)) throw badRequest("Quantity must be a whole number of kg.");
  if (quantityKg < batch.minOrderKg) throw badRequest("The minimum order is " + batch.minOrderKg + " kg.");
  if (quantityKg > batch.availableKg) throw badRequest("Only " + batch.availableKg + " kg is available.");
}

async function startPayment(order, { paymentGateway, serverUrl }) {
  if (!paymentGateway) throw new AppError(503, "Online payment is not configured yet. Please try again later.");
  return paymentGateway.init({ order, serverUrl });
}

export async function createOrder(buyer, body, payment) {
  onlyFields(body, ["batchId", "quantityKg", "buyerPhone", "deliveryDistrict", "deliveryAddress"]);
  const batchId = objectId(body.batchId, "batch");
  const quantityKg = wholeNumber(body.quantityKg, "Quantity (kg)", { min: 1 });
  const buyerPhone = phone(body.buyerPhone);
  const deliveryDistrict = district(body.deliveryDistrict, "Delivery district");
  const deliveryAddress = text(body.deliveryAddress, "Delivery address", { min: 5, max: 500 });

  const batch = await Batch.findById(batchId).lean();
  checkOrderRules(batch, quantityKg);

  // totalAmount is always calculated here, never taken from the client.
  const order = await Order.create({
    batchId: batch._id, batchTitle: batch.title, cropName: batch.cropName, image: batch.image, harvestDate: batch.harvestDate,
    operatorEmail: batch.operatorEmail, farmName: batch.farmName,
    buyerName: buyer.name, buyerEmail: buyer.email, buyerPhone, deliveryAddress, deliveryDistrict,
    quantityKg, pricePerKg: batch.pricePerKg, deliveryCharge: batch.deliveryCharge,
    totalAmount: orderTotal(quantityKg, batch.pricePerKg, batch.deliveryCharge),
    status: "pending", paymentStatus: "unpaid", tranId: newTranId(),
  });
  const url = await startPayment(order.toObject(), payment);
  return { order: toOrder(order.toObject()), url };
}

// Pay again for a pending or failed (never paid) order with a fresh transaction ID.
export async function payOrder(buyer, id, payment) {
  const order = await Order.findOne({ _id: objectId(id, "order ID"), buyerEmail: buyer.email }).lean();
  if (!order) throw notFound("Order not found");
  if (order.paymentStatus !== "unpaid" || !["pending", "failed"].includes(order.status)) {
    throw conflict("This order can no longer be paid.");
  }
  const batch = await Batch.findById(order.batchId).lean();
  checkOrderRules(batch, order.quantityKg);
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, paymentStatus: "unpaid", status: order.status },
    { $set: { status: "pending", tranId: newTranId() } },
    { returnDocument: "after", lean: true },
  );
  if (!updated) throw conflict("This order changed. Reload and try again.");
  return { order: toOrder(updated), url: await startPayment(updated, payment) };
}

export async function listMyOrders(email, query) {
  const filter = { buyerEmail: email };
  if (orderStatuses.includes(query.status)) filter.status = query.status;
  const { page, limit, skip } = pagination(query, 10);
  const [orders, total] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);
  return { orders: orders.map(toOrder), total, page, totalPages: Math.ceil(total / limit) };
}

export async function getMyOrder(email, id) {
  const order = await Order.findOne({ _id: objectId(id, "order ID"), buyerEmail: email }).lean();
  if (!order) throw notFound("Order not found");
  const payments = await Payment.find({ orderId: order._id }).sort({ createdAt: -1 }).lean();
  return { order: toOrder(order), payments: payments.map(toPayment) };
}

// Optional feature: after delivery, the buyer rates the batch (1–5) with a short review.
export async function reviewOrder(email, id, body) {
  onlyFields(body, ["rating", "comment"]);
  const rating = wholeNumber(body.rating, "Rating", { min: 1, max: 5 });
  const comment = text(body.comment, "Review", { min: 3, max: 500 });
  const order = await Order.findOneAndUpdate(
    { _id: objectId(id, "order ID"), buyerEmail: email, status: "delivered", review: { $exists: false } },
    { $set: { review: { rating, comment, createdAt: new Date() } } },
    { returnDocument: "after", lean: true },
  );
  if (!order) throw conflict("Only delivered orders without a review can be rated.");
  return toOrder(order);
}
