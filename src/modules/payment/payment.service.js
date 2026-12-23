import { Payment, paymentRecordStatuses } from "./payment.model.js";
import { Order } from "../order/order.model.js";
import { Batch } from "../batch/batch.model.js";
import { isValidPaymentFor } from "./sslcommerz.js";
import { escapeRegex, pagination } from "../../utils/validate.js";

export function toPayment(payment) {
  return {
    id: payment._id.toString(),
    orderId: payment.orderId.toString(),
    batchId: payment.batchId.toString(),
    tranId: payment.tranId,
    valId: payment.valId ?? null,
    amount: payment.amount,
    currency: payment.currency,
    status: payment.status,
    cardType: payment.cardType || "",
    buyerEmail: payment.buyerEmail,
    operatorEmail: payment.operatorEmail,
    cropName: payment.cropName,
    createdAt: payment.createdAt.toISOString(),
  };
}

function recordFor(order, fields) {
  return {
    orderId: order._id, batchId: order.batchId, tranId: order.tranId, amount: order.totalAmount, currency: "BDT",
    buyerEmail: order.buyerEmail, operatorEmail: order.operatorEmail, cropName: order.cropName, ...fields,
  };
}

// Called after SSLCommerz validated the payment. Saves the VALID record, then
// reduces the batch's kg with one atomic, conditional update (Challenge 4).
export async function confirmValidPayment(order, validation) {
  if (!isValidPaymentFor(order, validation)) return { outcome: "fail", order };
  if (order.paymentStatus !== "unpaid") return { outcome: "success", order };

  try {
    await Payment.create(recordFor(order, {
      status: "VALID", valId: validation.val_id, cardType: String(validation.card_type || validation.card_brand || "").slice(0, 60),
    }));
  } catch (error) {
    // The success redirect and the IPN can arrive together; only the first one continues.
    if (error?.code === 11000) return { outcome: "success", order: await Order.findById(order._id).lean() };
    throw error;
  }

  const updated = await Batch.findOneAndUpdate(
    { _id: order.batchId, status: "open", availableKg: { $gte: order.quantityKg } },
    { $inc: { availableKg: -order.quantityKg } },
    { returnDocument: "after" },
  );
  // If the kg is gone, the order is not confirmed: refund pending (the VALID record stays for the refund).
  const set = updated ? { status: "confirmed", paymentStatus: "paid" } : { status: "cancelled", paymentStatus: "refund_pending" };
  const saved = await Order.findOneAndUpdate({ _id: order._id, paymentStatus: "unpaid" }, { $set: set }, { returnDocument: "after", lean: true });
  return { outcome: "success", order: saved ?? order, soldOut: !updated };
}

// Fail / cancel: the order becomes 'failed' and a FAILED or CANCELLED record is saved.
export async function recordUnsuccessfulPayment(order, status) {
  const failed = await Order.findOneAndUpdate(
    { _id: order._id, status: "pending", paymentStatus: "unpaid" },
    { $set: { status: "failed" } },
    { returnDocument: "after", lean: true },
  );
  if (failed) await Payment.create(recordFor(order, { status }));
  return failed ?? order;
}

// Handles the POSTs SSLCommerz sends to success_url, fail_url, cancel_url and ipn_url.
export async function handleGatewayCallback(gateway, action, body) {
  const tranId = typeof body?.tran_id === "string" ? body.tran_id : "";
  if (!/^KH[a-f0-9]{24}$/.test(tranId)) return null;
  const order = await Order.findOne({ tranId }).lean();
  if (!order) return null;

  if (action === "success" || action === "ipn") {
    const validation = await gateway.validate(body.val_id);
    if (isValidPaymentFor(order, validation)) return confirmValidPayment(order, validation);
    // Unverified "success" posts change nothing; the buyer can still pay the pending order.
    return { outcome: "fail", order };
  }

  // A fail or cancel post is checked with SSLCommerz before the order is closed.
  const valid = await gateway.findValidTransaction(tranId).catch(() => null);
  if (valid) {
    const validation = await gateway.validate(valid.val_id);
    if (isValidPaymentFor(order, validation)) return confirmValidPayment(order, validation);
  }
  const status = action === "cancel" ? "CANCELLED" : "FAILED";
  return { outcome: action === "cancel" ? "cancel" : "fail", order: await recordUnsuccessfulPayment(order, status) };
}

function filterFrom(query, base) {
  const filter = { ...base };
  if (paymentRecordStatuses.includes(query.status)) filter.status = query.status;
  if (typeof query.search === "string" && query.search.trim()) {
    const pattern = new RegExp(escapeRegex(query.search.trim().slice(0, 100)), "i");
    filter.$or = [{ tranId: pattern }, { cropName: pattern }, { buyerEmail: pattern }, { operatorEmail: pattern }];
  }
  return filter;
}

async function listPayments(filter, query, revenueScope) {
  const { page, limit, skip } = pagination(query, 10);
  const [payments, total, [revenue]] = await Promise.all([
    Payment.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Payment.countDocuments(filter),
    Payment.aggregate([{ $match: { ...revenueScope, status: "VALID" } }, { $group: { _id: null, total: { $sum: "$amount" } } }]),
  ]);
  return { payments: payments.map(toPayment), total, page, totalPages: Math.ceil(total / limit), validRevenue: revenue?.total ?? 0 };
}

export function listMyPayments(email, query) {
  return listPayments(filterFrom(query, { buyerEmail: email }), query, { buyerEmail: email });
}

export function listAllPayments(query) {
  return listPayments(filterFrom(query, {}), query, {});
}
