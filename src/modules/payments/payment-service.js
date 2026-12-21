import { ObjectId } from "mongodb";
import { COLLECTIONS } from "../../config/domain-models.js";
import { OrderInputError } from "../orders/order-validation.js";
import { orderResponse } from "../orders/order.routes.js";
import { expirePendingReservations, nextOrderTimestamp, orderTransaction, releaseReservation } from "../orders/reservation-expiry.js";
import { GatewayError, GatewayRejectedError } from "./payment-providers.js";

const HOLD_MINUTES = 35;

export function paymentReceiptEmail(provider, accountEmail, suppliedEmail) {
  const email = typeof suppliedEmail === "string" ? suppliedEmail.trim() : accountEmail;
  const maximum = provider === "sslcommerz" ? 50 : 254;
  if (typeof email !== "string" || email.length > maximum || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new OrderInputError("Provide a valid payment receipt email of up to " + maximum + " characters.");
  }
  return email;
}

export function createPaymentService({ db, config, gateways }) {
  const orders = db.collection(COLLECTIONS.orders);
  const payments = db.collection(COLLECTIONS.payments);
  const checkouts = db.collection(COLLECTIONS.paymentCheckouts);
  const refunds = db.collection(COLLECTIONS.refunds);

  async function ownOrder(orderId, buyerId) {
    const order = await orders.findOne({ _id: orderId, buyerId });
    if (!order) throw new OrderInputError("Order not found.", 404);
    return order;
  }

  async function summary(order) {
    const checkout = await checkouts.findOne({ orderId: order._id });
    const payment = checkout && await payments.findOne({ _id: checkout.paymentId });
    const refund = payment && await refunds.findOne({ paymentId: payment._id });
    return {
      order: orderResponse(order),
      payment: payment ? {
        provider: payment.provider, status: payment.status, amountMinor: payment.amountMinor,
        checkoutStatus: checkout.status, verifiedAt: payment.verifiedAt?.toISOString() ?? null,
        checkoutUrl: checkout.status === "ready" && payment.status === "pending" && order.status === "pending_payment" && order.expiresAt > new Date()
          ? checkout.checkoutUrl : null,
        refundStatus: refund?.status ?? null,
      } : null,
    };
  }

  async function createCheckout(orderId, user, receiptEmail) {
    await ownOrder(orderId, user.id);
    await expirePendingReservations(db, { orderId, buyerId: user.id });
    const result = await orderTransaction(db, async (session) => {
      const order = await orders.findOne({ _id: orderId, buyerId: user.id }, { session });
      if (!order || order.status !== "pending_payment" || order.expiresAt <= new Date()) {
        throw new OrderInputError("This reservation is no longer awaiting payment.", 409);
      }
      const checkout = await checkouts.findOne({ orderId }, { session });
      if (checkout) return { order, checkout };
      const provider = config.provider;
      if (!gateways[provider]) throw new OrderInputError("Online payments are temporarily unavailable.", 503);
      const email = paymentReceiptEmail(provider, user.email, receiptEmail);
      const now = new Date();
      const paymentId = new ObjectId();
      const payment = { _id: paymentId, orderId, provider, merchantReference: "KH" + paymentId.toHexString(),
        amountMinor: order.totalMinor, currency: order.currency, status: "pending", createdAt: now, updatedAt: now };
      const initialized = { orderId, paymentId, provider, status: "initializing", createdAt: now, updatedAt: now };
      // Serialize checkout creation with expiry and any concurrent requests.
      const expiresAt = new Date(now.getTime() + HOLD_MINUTES * 60000);
      const held = await orders.updateOne({ _id: orderId, status: "pending_payment" },
        { $set: { expiresAt, updatedAt: nextOrderTimestamp(order) } }, { session });
      if (held.matchedCount !== 1) throw new OrderInputError("Reservation changed. Refresh your order.", 409);
      await payments.insertOne(payment, { session });
      await checkouts.insertOne(initialized, { session });
      return { checkout: initialized, payment, order, email };
    });
    if (result.payment) {
      const { payment, order, checkout } = result;
      try {
        const batch = await db.collection(COLLECTIONS.batches).findOne({ _id: order.batchId });
        const farm = await db.collection(COLLECTIONS.operators).findOne({ userId: order.operatorId });
        const response = await gateways[payment.provider].start(payment, order, { ...user, email: result.email }, batch, farm);
        await checkouts.updateOne({ _id: checkout._id, status: "initializing" }, {
          $set: { status: "ready", checkoutUrl: response.checkoutUrl, providerSessionId: response.sessionId, updatedAt: new Date() },
        });
      } catch (error) {
        if (error instanceof GatewayRejectedError) await applyVerified(payment, { status: "failed" });
        // A timeout may still have created a provider session. Keep the reference
        // and never start a second charge for this reservation.
        await checkouts.updateOne({ _id: checkout._id, status: "initializing" }, {
          $set: { status: "uncertain", updatedAt: new Date() },
        });
      }
    }
    return summary(await ownOrder(orderId, user.id));
  }

  async function applyVerified(payment, verification) {
    if (!verification) return;
    await orderTransaction(db, async (session) => {
      const current = await payments.findOne({ _id: payment._id }, { session });
      const order = await orders.findOne({ _id: payment.orderId }, { session });
      if (!current || !order || current.status === "succeeded") return;
      const now = new Date();
      if (verification.status === "succeeded") {
        if (typeof verification.transactionId !== "string" || !verification.transactionId) throw new GatewayError("Missing provider transaction identity.");
        await payments.updateOne({ _id: current._id }, { $set: {
          status: "succeeded", providerTransactionId: verification.transactionId, verifiedAt: now, updatedAt: nextOrderTimestamp(current),
        } }, { session });
        if (order.status === "pending_payment" && !verification.risky && order.expiresAt > now) {
          await orders.updateOne({ _id: order._id, status: "pending_payment" }, {
            $set: { status: "confirmed", updatedAt: nextOrderTimestamp(order) }, $unset: { expiresAt: "" },
          }, { session });
          return;
        }
        // No fulfillment after a reservation was released or payment is high risk.
        if (order.status === "pending_payment") await releaseReservation(db, order, session, "cancelled");
        await refunds.updateOne({ reference: "KH-RF-" + current._id.toHexString() }, { $setOnInsert: {
          orderId: order._id, paymentId: current._id, reference: "KH-RF-" + current._id.toHexString(),
          amountMinor: current.amountMinor, currency: current.currency, status: "requested",
          reason: verification.risky ? "Provider flagged payment risk." : "Verified payment arrived after the reservation ended.",
          createdAt: now, updatedAt: now,
        } }, { upsert: true, session });
      } else if (["failed", "cancelled"].includes(verification.status) && current.status === "pending") {
        await payments.updateOne({ _id: current._id }, { $set: {
          status: verification.status, verifiedAt: now, updatedAt: nextOrderTimestamp(current),
        } }, { session });
        if (order.status === "pending_payment") await releaseReservation(db, order, session, "cancelled");
      }
    });
  }

  async function reconcile(payment, checkout, valId) {
    const gateway = gateways[payment.provider];
    if (!gateway || payment.status === "succeeded") return;
    const verification = await gateway.verify(payment, checkout, valId);
    await applyVerified(payment, verification);
  }

  async function status(orderId, buyerId) {
    await ownOrder(orderId, buyerId);
    const checkout = await checkouts.findOne({ orderId });
    if (checkout) {
      const payment = await payments.findOne({ _id: checkout.paymentId });
      if (payment) {
        try { await reconcile(payment, checkout); } catch (error) {
          if (!(error instanceof GatewayError)) throw error;
          // The stored state remains visible during provider outages.
        }
      }
    }
    await expirePendingReservations(db, { orderId, buyerId });
    return summary(await ownOrder(orderId, buyerId));
  }

  async function callback(provider, reference, valId) {
    if (typeof reference !== "string" || !/^KH[a-f0-9]{24}$/.test(reference)) return null;
    const payment = await payments.findOne({ provider, merchantReference: reference });
    if (!payment) return null;
    const checkout = await checkouts.findOne({ paymentId: payment._id });
    if (!checkout || !gateways[provider]) return null;
    await reconcile(payment, checkout, valId);
    return payment.orderId.toHexString();
  }

  async function stripeEvent(sessionId) {
    if (typeof sessionId !== "string" || !/^cs_test_[\w]+$/.test(sessionId)) return;
    const checkout = await checkouts.findOne({ provider: "stripe", providerSessionId: sessionId });
    if (!checkout) return;
    const payment = await payments.findOne({ _id: checkout.paymentId });
    if (payment) await reconcile(payment, checkout);
  }

  return { createCheckout, status, callback, stripeEvent };
}
