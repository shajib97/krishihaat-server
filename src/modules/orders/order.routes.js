import { createHash } from "node:crypto";
import { batchTerms } from "../batches/batch-terms.js";
import { Router } from "express";
import { COLLECTIONS } from "../../config/domain-models.js";
import { publishedHarvests } from "../marketplace/published-harvests.js";
import { OrderInputError, calculateOrderTotal, parseOrderId, parseOrderQuery, parsePreorderBody } from "./order-validation.js";
import { expirePendingReservations, nextOrderTimestamp, orderTransaction, RESERVATION_MINUTES } from "./reservation-expiry.js";

import { orderPaymentStatuses } from "./order-payment-status.js";

export function orderResponse(order) {
  return {
    id: order._id.toString(), orderNumber: order.orderNumber,
    batchId: order.batchId.toString(), cropId: order.cropId.toString(), cropName: order.cropName,
    expectedHarvestAt: order.expectedHarvestAt.toISOString(),
    quantityGrams: order.quantityGrams, priceMinorPerKg: order.priceMinorPerKg, totalMinor: order.totalMinor, deliveryFeeMinor: order.deliveryFeeMinor ?? 0,
    currency: order.currency, fulfillment: order.fulfillment, status: order.status,
    expiresAt: order.expiresAt?.toISOString() ?? null,
    cancellationReason: order.cancellationReason ?? null,
    createdAt: order.createdAt.toISOString(), updatedAt: order.updatedAt.toISOString(),
  };
}

function makeOrderNumber(buyerId, requestId) {
  // The unique order number doubles as an account-scoped idempotency key.
  const hash = createHash("sha256").update(buyerId).update("\0").update(requestId).digest("hex");
  return "KH-" + hash.slice(0, 32).toUpperCase();
}

function sameRequest(order, input) {
  const a = order.fulfillment;
  const b = input.fulfillment;
  return order.batchId.equals(input.batchId) && order.quantityGrams === input.quantityGrams &&
    order.priceMinorPerKg === input.expectedPriceMinorPerKg && (order.deliveryFeeMinor ?? 0) === input.expectedDeliveryFeeMinor && a.method === b.method &&
    a.contactName === b.contactName && a.contactPhone === b.contactPhone && (a.address ?? null) === (b.address ?? null);
}

function existingReservation(order, input) {
  if (!sameRequest(order, input)) {
    throw new OrderInputError("This request ID has already been used for a different preorder.", 409);
  }
  return { order, created: false };
}

export function createBuyerOrderRouter({ db }) {
  const router = Router();
  const orders = db.collection(COLLECTIONS.orders);
  const batches = db.collection(COLLECTIONS.batches);

  router.post("/", async (req, res) => {
    const input = parsePreorderBody(req.body);
    const buyerId = req.auth.user.id;
    const orderNumber = makeOrderNumber(buyerId, input.requestId);
    const ownRequest = { orderNumber, buyerId };

    // Restore expired capacity before attempting to reserve this harvest.
    await expirePendingReservations(db, { batchId: input.batchId });
    await expirePendingReservations(db, { buyerId, orderNumber });
    let result;
    try {
      result = await orderTransaction(db, async (session) => {
        const existing = await orders.findOne(ownRequest, { session });
        if (existing) return existingReservation(existing, input);

        const batch = await batches.aggregate([...publishedHarvests({ _id: input.batchId }), { $limit: 1 }], { session }).next();
        if (!batch) throw new OrderInputError("This harvest is no longer available for preorder.", 409);
        if (batch.priceMinorPerKg !== input.expectedPriceMinorPerKg) {
          throw new OrderInputError("The harvest price has changed. Refresh the listing before ordering.", 409);
        }
        const terms = batchTerms(batch);
        const deliveryFeeMinor = input.fulfillment.method === "delivery" ? terms.deliveryFeeMinor : 0;
        if (input.expectedDeliveryFeeMinor !== deliveryFeeMinor) {
          throw new OrderInputError("The delivery charge has changed. Refresh the listing before ordering.", 409);
        }
        if (input.quantityGrams < terms.minimumOrderGrams) {
          throw new OrderInputError("Order at least " + terms.minimumOrderGrams / 1000 + " kg for this harvest.", 400);
        }
        if (batch.availableQuantityGrams < input.quantityGrams) {
          throw new OrderInputError("There is not enough available stock for this quantity.", 409);
        }
        const totalMinor = calculateOrderTotal(input.quantityGrams, batch.priceMinorPerKg, deliveryFeeMinor);
        const now = new Date();
        const order = {
          orderNumber, buyerId, operatorId: batch.operatorId,
          batchId: batch._id, cropId: batch.cropId, cropName: batch.crop.name,
          expectedHarvestAt: batch.expectedHarvestAt,
          quantityGrams: input.quantityGrams, priceMinorPerKg: batch.priceMinorPerKg, totalMinor, deliveryFeeMinor,
          currency: "BDT", fulfillment: input.fulfillment, status: "pending_payment",
          expiresAt: new Date(now.getTime() + RESERVATION_MINUTES * 60000), createdAt: now, updatedAt: now,
        };

        const reservation = await batches.updateOne(
          { _id: batch._id, status: "open", availableQuantityGrams: { $gte: input.quantityGrams } },
          { $inc: { availableQuantityGrams: -input.quantityGrams }, $set: { updatedAt: nextOrderTimestamp(batch) } },
          { session },
        );
        if (reservation.matchedCount !== 1) throw new OrderInputError("Available stock has changed. Refresh the listing.", 409);

        const { insertedId } = await orders.insertOne(order, { session });
        return { order: { ...order, _id: insertedId }, created: true };
      });
    } catch (error) {
      if (error.code !== 11000) throw error;
      // A competing retry won the unique constraint. Its transaction is the
      // only one that can reserve stock for this request.
      const existing = await orders.findOne(ownRequest);
      if (!existing) throw error;
      result = existingReservation(existing, input);
    }

    res.location("/api/buyer/orders/" + result.order._id.toString());
    return res.status(result.created ? 201 : 200).json({ success: true, order: orderResponse(result.order) });
  });

  router.get("/", async (req, res) => {
    const { filter, page: requestedPage, limit } = parseOrderQuery(req.query);
    const buyerId = req.auth.user.id;
    await expirePendingReservations(db, { buyerId });
    const owner = { buyerId, ...filter };
    const total = await orders.countDocuments(owner);
    const totalPages = Math.ceil(total / limit);
    const page = Math.min(requestedPage, Math.max(1, totalPages));
    const records = await orders.find(owner).sort({ createdAt: -1, _id: 1 }).skip((page - 1) * limit).limit(limit).toArray();
    const statuses = await orderPaymentStatuses(db, records);
    return res.json({ success: true, orders: records.map(order => ({
      ...orderResponse(order), paymentStatus: statuses.get(order._id.toString()) || "unpaid",
    })), pagination: { page, limit, total, totalPages } });
  });

  router.get("/:id", async (req, res) => {
    const buyerId = req.auth.user.id;
    const id = parseOrderId(req.params.id);
    await expirePendingReservations(db, { buyerId, orderId: id });
    const order = await orders.findOne({ _id: id, buyerId });
    if (!order) throw new OrderInputError("Order not found.", 404);
    return res.json({ success: true, order: orderResponse(order) });
  });

  router.use((error, _req, res, next) => {
    if (error instanceof OrderInputError) return res.status(error.status).json({ success: false, message: error.message });
    if (error.code === 121) return res.status(400).json({ success: false, message: "Order data does not match the preorder requirements." });
    if (error.code === 20) return res.status(503).json({ success: false, message: "Preorders require MongoDB transaction support." });
    return next(error);
  });

  return router;
}
