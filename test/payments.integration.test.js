import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { createPaymentGateways, GatewayError } from "../src/modules/payments/payment-providers.js";
import { createPaymentService, paymentReceiptEmail } from "../src/modules/payments/payment-service.js";
import { readPaymentConfig } from "../src/modules/payments/payment-config.js";
import { readConfig } from "../src/config/env.js";
import { connectDatabase } from "../src/config/database.js";
import { COLLECTIONS } from "../src/config/domain-models.js";
import { expirePendingReservations } from "../src/modules/orders/reservation-expiry.js";

test("payment selection prefers SSLCommerz and accepts Stripe test credentials as fallback", () => {
  const origin = "http://localhost:3000";
  const config = readPaymentConfig({ SSLCOMMERZ_STORE_ID: "sandbox", SSLCOMMERZ_STORE_PASSWORD: "secret", STRIPE_SECRET_KEY: "sk_test_example" }, [origin], origin);
  assert.equal(config.provider, "sslcommerz");
  assert.equal(readPaymentConfig({ STRIPE_SECRET_KEY: "sk_test_example" }, [origin], origin).provider, "stripe");
  assert.equal(readPaymentConfig({ STRIPE_SECRET_KEY: "sk_live_example" }, [origin], origin).provider, null);
});

test("SSLCommerz accepts a valid shorter receipt email for long account addresses", () => {
  const longEmail = "a".repeat(45) + "@example.com";
  assert.throws(() => paymentReceiptEmail("sslcommerz", longEmail), { status: 400 });
  assert.equal(paymentReceiptEmail("sslcommerz", longEmail, "buyer@example.com"), "buyer@example.com");
  assert.equal(paymentReceiptEmail("stripe", longEmail), longEmail);
  assert.throws(() => paymentReceiptEmail("sslcommerz", longEmail, "not-an-email"), { status: 400 });
});

test("SSLCommerz verifies gateway reference, amount, currency and risk from server response", async () => {
  const config = { ssl: { id: "test", password: "test" }, origin: "http://localhost:3000" };
  const payment = { merchantReference: "KH" + new ObjectId().toHexString(), amountMinor: 12500, currency: "BDT" };
  let amount = "125.00";
  const gateway = createPaymentGateways(config, async (url, options) => {
    assert.equal(new URL(url).hostname, "sandbox.sslcommerz.com");
    assert.equal(options.redirect, "error");
    return new Response(JSON.stringify({ status: "VALID", tran_id: payment.merchantReference, amount, currency: "BDT", val_id: "test-validation", risk_level: "0" }));
  }).sslcommerz;
  assert.deepEqual(await gateway.verify(payment, {}, "test-validation"), { status: "succeeded", transactionId: "test-validation", risky: false });
  assert.equal((await gateway.verify(payment, {})).status, "succeeded");
  amount = "1.00";
  await assert.rejects(gateway.verify(payment, {}, "test-validation"), GatewayError);
});

test("checkout creates one session, confirms verified payment once, and requests refund after expiry", {
  skip: process.env.RUN_PAYMENT_INTEGRATION_TESTS !== "1",
}, async () => {
  const { client, db } = await connectDatabase(readConfig());
  const ids = { crop: new ObjectId(), batch: new ObjectId(), order: new ObjectId(), late: new ObjectId(), cancelled: new ObjectId() };
  const suffix = randomUUID();
  const buyer = { id: "payment-buyer-" + suffix, email: "buyer@example.com" };
  const operator = "payment-operator-" + suffix;
  const now = new Date();
  const date = new Date(now.getTime() + 86400000);
  const orders = db.collection(COLLECTIONS.orders);
  let starts = 0;
  const verified = new Map();
  const service = createPaymentService({
    db, config: { provider: "sslcommerz" }, gateways: { sslcommerz: {
      async start() {
        starts++;
        return { checkoutUrl: "https://sandbox.sslcommerz.com/gwprocess/test", sessionId: randomUUID() };
      },
      async verify(payment) { return verified.get(payment.merchantReference) ?? null; },
    } },
  });

  async function insertOrder(id) {
    await orders.insertOne({
      _id: id, orderNumber: "TEST-" + id.toHexString(), buyerId: buyer.id, operatorId: operator,
      batchId: ids.batch, cropId: ids.crop, cropName: "Test crop", expectedHarvestAt: date,
      quantityGrams: 1000, priceMinorPerKg: 12500, totalMinor: 12500, currency: "BDT",
      fulfillment: { method: "collection", contactName: "Test buyer", contactPhone: "01700000000" },
      status: "pending_payment", expiresAt: new Date(Date.now() + 900000), createdAt: now, updatedAt: now,
    });
  }

  const reference = async id => (await db.collection(COLLECTIONS.payments).findOne({ orderId: id })).merchantReference;
  const stock = async () => (await db.collection(COLLECTIONS.batches).findOne({ _id: ids.batch })).availableQuantityGrams;
  try {
    await db.collection(COLLECTIONS.batches).insertOne({
      _id: ids.batch, slug: "payment-test-" + suffix, cropId: ids.crop, operatorId: operator, district: "Dhaka",
      expectedHarvestAt: date, totalQuantityGrams: 10000, availableQuantityGrams: 7000, priceMinorPerKg: 12500,
      currency: "BDT", status: "open", createdAt: now, updatedAt: now,
    });
    await Promise.all([insertOrder(ids.order), insertOrder(ids.late), insertOrder(ids.cancelled)]);
    await assert.rejects(service.createCheckout(ids.order, { id: "other" }), { status: 404 });
    await Promise.all([service.createCheckout(ids.order, buyer), service.createCheckout(ids.order, buyer)]);
    assert.equal(starts, 1);
    const first = await reference(ids.order);
    await service.callback("sslcommerz", first, "forged");
    assert.equal((await service.status(ids.order, buyer.id)).order.status, "pending_payment");
    verified.set(first, { status: "succeeded", transactionId: randomUUID() });
    await Promise.all([service.callback("sslcommerz", first), service.callback("sslcommerz", first)]);
    assert.equal((await service.status(ids.order, buyer.id)).order.status, "confirmed");
    assert.equal(await stock(), 7000);

    await service.createCheckout(ids.late, buyer);
    await orders.updateOne({ _id: ids.late }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await expirePendingReservations(db, { orderId: ids.late });
    const late = await reference(ids.late);
    verified.set(late, { status: "succeeded", transactionId: randomUUID() });
    await service.callback("sslcommerz", late);
    const lateResult = await service.status(ids.late, buyer.id);
    assert.equal(lateResult.order.status, "expired");
    assert.equal(lateResult.payment.refundStatus, "requested");
    assert.equal(await stock(), 8000);

    await service.createCheckout(ids.cancelled, buyer);
    const cancelled = await reference(ids.cancelled);
    verified.set(cancelled, { status: "cancelled" });
    await service.callback("sslcommerz", cancelled);
    assert.equal((await service.status(ids.cancelled, buyer.id)).order.status, "cancelled");
    assert.equal(await stock(), 9000);
  } finally {
    const own = { orderId: { $in: [ids.order, ids.late, ids.cancelled] } };
    await db.collection(COLLECTIONS.refunds).deleteMany(own);
    await db.collection(COLLECTIONS.paymentCheckouts).deleteMany(own);
    await db.collection(COLLECTIONS.payments).deleteMany(own);
    await orders.deleteMany({ _id: own.orderId });
    await db.collection(COLLECTIONS.batches).deleteOne({ _id: ids.batch });
    await client.close();
  }
});
