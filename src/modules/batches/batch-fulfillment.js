import { COLLECTIONS } from "../../config/domain-models.js";
import { nextOrderTimestamp } from "../orders/reservation-expiry.js";
import { requestPaymentRefund } from "../payments/refund-request.js";
import { BatchInputError } from "./batch-validation.js";

const reservedStatuses = ["pending_payment", "confirmed", "awaiting_harvest", "ready_for_collection", "out_for_delivery", "cancellation_requested"];
const dispatchable = ["confirmed", "awaiting_harvest"];

export async function applyBatchFulfillment(db, batch, status, session) {
  const orders = db.collection(COLLECTIONS.orders);
  const owner = { batchId: batch._id, operatorId: batch.operatorId };
  const active = await orders.find({ ...owner, status: { $in: reservedStatuses } }, { session }).toArray();

  if (status === "delivered") {
    if (active.some(order => !["out_for_delivery", "ready_for_collection"].includes(order.status))) {
      throw new BatchInputError("All active orders must be dispatched before completing this harvest.", 409);
    }
    for (const order of active) {
      await orders.updateOne({ _id: order._id, ...owner, status: order.status }, {
        $set: { status: "completed", updatedAt: nextOrderTimestamp(order) },
      }, { session });
    }
    return batch.availableQuantityGrams;
  }

  const heldGrams = active.reduce((sum, order) => sum + order.quantityGrams, 0);
  if (heldGrams !== batch.totalQuantityGrams - batch.availableQuantityGrams) {
    throw new BatchInputError("Reserved stock does not match the active orders. Resolve inventory before changing fulfillment.", 409);
  }
  if (status === "dispatched" && active.some(order => order.status !== "pending_payment" && !dispatchable.includes(order.status))) {
    throw new BatchInputError("Resolve outstanding order changes before dispatching.", 409);
  }
  const paidOrders = active.filter(order => order.status !== "pending_payment");
  const captured = await db.collection(COLLECTIONS.payments).find({
    orderId: { $in: active.map(order => order._id) }, status: "succeeded",
  }, { session }).toArray();
  const paidIds = new Set(captured.map(payment => payment.orderId.toString()));
  if (paidOrders.some(order => !paidIds.has(order._id.toString()))) {
    throw new BatchInputError("One or more confirmed orders have no verified payment.", 409);
  }

  let releasedGrams = 0;
  const reason = status === "cancelled" ? "Harvest cancelled by the farm operator." : "Harvest dispatched before payment was completed.";
  for (const order of active) {
    const cancel = status === "cancelled" || order.status === "pending_payment";
    const nextStatus = cancel ? "cancelled" : order.fulfillment.method === "collection" ? "ready_for_collection" : "out_for_delivery";
    await orders.updateOne({ _id: order._id, ...owner, status: order.status }, {
      $set: { status: nextStatus, updatedAt: nextOrderTimestamp(order), ...(cancel ? { cancellationReason: reason } : {}) },
      $unset: { expiresAt: "" },
    }, { session });
    if (cancel) releasedGrams += order.quantityGrams;
  }

  const cancelledIds = new Set(active.filter(order => status === "cancelled" || order.status === "pending_payment").map(order => order._id.toString()));
  for (const payment of captured) {
    if (cancelledIds.has(payment.orderId.toString())) await requestPaymentRefund(db, payment, reason, session);
  }
  return batch.availableQuantityGrams + releasedGrams;
}
