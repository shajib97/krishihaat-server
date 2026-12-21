import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { createApp } from "../src/app.js";
import { createAuth } from "../src/config/auth.js";
import { connectDatabase } from "../src/config/database.js";
import { readConfig } from "../src/config/env.js";
import { COLLECTIONS } from "../src/config/domain-models.js";
import { databaseIds } from "../src/modules/account/account.js";
import { createPaymentService } from "../src/modules/payments/payment-service.js";

test("operator fulfillment updates paid orders, releases pending stock and creates one refund request per captured payment", {
  skip: process.env.RUN_FULFILLMENT_INTEGRATION_TESTS !== "1",
}, async () => {
  const configured = readConfig();
  const config = { ...configured, email: { ...configured.email, requireVerification: false } };
  const { client, db } = await connectDatabase(config);
  const auth = createAuth({ client, db, config, sendEmail: null });
  const app = createApp({ auth, db, trustedOrigins: config.trustedOrigins });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const suffix = randomUUID();
  const emails = ["owner", "other", "buyer"].map(role => "kh-fulfill-" + role + "-" + suffix + "@example.com");
  const batchIds = [new ObjectId(), new ObjectId()];
  const cropId = new ObjectId();
  const orderIds = [];
  const now = new Date();
  const harvest = new Date(now.getTime() + 86400000);
  const verified = new Map();
  const gateway = { async verify(payment) { return verified.get(payment.merchantReference) ?? null; } };
  const paymentService = createPaymentService({ db, config: { provider: "sslcommerz" }, gateways: { sslcommerz: gateway } });

  async function request(path, { method = "GET", token, cookie, body } = {}) {
    const headers = { Origin: config.clientUrl };
    if (token) headers.Authorization = "Bearer " + token;
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(origin + path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json(), cookie: response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ") };
  }
  async function register(email, requestedRole) {
    const result = await request("/api/auth/sign-up/email", { method: "POST", body: { name: "Temporary fulfillment test", email, password: "Test!" + suffix, requestedRole } });
    assert.equal(result.status, 200);
    const user = { id: result.body.user.id, cookie: result.cookie };
    if (requestedRole === "operator") {
      await db.collection("user").updateOne({ email }, { $set: { operatorVerified: true } });
      await db.collection(COLLECTIONS.operators).insertOne({ userId: user.id, farmName: "Temporary fulfillment farm", district: "Dhaka", status: "verified", createdAt: now, updatedAt: now });
    }
    const token = await request("/api/auth/token", { cookie: user.cookie });
    assert.equal(token.status, 200);
    return { ...user, token: token.body.token };
  }
  async function order(batchId, owner, buyer, status, method = "delivery") {
    const id = new ObjectId();
    orderIds.push(id);
    await db.collection(COLLECTIONS.orders).insertOne({
      _id: id, orderNumber: "TEST-" + id.toHexString(), buyerId: buyer.id, operatorId: owner.id,
      batchId, cropId, cropName: "Test crop", expectedHarvestAt: harvest, quantityGrams: 1000,
      priceMinorPerKg: 6500, totalMinor: 6500, currency: "BDT", status,
      ...(status === "pending_payment" ? { expiresAt: new Date(Date.now() + 900000) } : {}),
      fulfillment: { method, contactName: "Test buyer", contactPhone: "01700000000", ...(method === "delivery" ? { address: "Test address" } : {}) },
      createdAt: now, updatedAt: now,
    });
    const paymentId = new ObjectId();
    const reference = "KH" + paymentId.toHexString();
    await db.collection(COLLECTIONS.payments).insertOne({ _id: paymentId, orderId: id, provider: "sslcommerz", merchantReference: reference,
      amountMinor: 6500, currency: "BDT", status: status === "confirmed" ? "succeeded" : "pending",
      ...(status === "confirmed" ? { providerTransactionId: randomUUID(), verifiedAt: now } : {}), createdAt: now, updatedAt: now });
    await db.collection(COLLECTIONS.paymentCheckouts).insertOne({ orderId: id, paymentId, provider: "sslcommerz", status: "ready", createdAt: now, updatedAt: now });
    return { id, reference, paymentId };
  }

  try {
    const [owner, other, buyer] = await Promise.all([register(emails[0], "operator"), register(emails[1], "operator"), register(emails[2], "buyer")]);
    for (const batchId of batchIds) {
      await db.collection(COLLECTIONS.batches).insertOne({ _id: batchId, cropId, operatorId: owner.id, district: "Dhaka", slug: "fulfillment-test-" + batchId.toHexString(),
        expectedHarvestAt: harvest, totalQuantityGrams: 5000, availableQuantityGrams: 3000, priceMinorPerKg: 6500, currency: "BDT", status: "open", createdAt: now, updatedAt: now });
    }
    const paid = await order(batchIds[0], owner, buyer, "confirmed");
    const pending = await order(batchIds[0], owner, buyer, "pending_payment");
    const cancelledPaid = await order(batchIds[1], owner, buyer, "confirmed", "collection");
    const cancelledPending = await order(batchIds[1], owner, buyer, "pending_payment");

    const dashboard = await request("/api/buyer/dashboard", { token: buyer.token });
    assert.equal(dashboard.status, 200);
    assert.deepEqual(dashboard.body.stats, { totalOrders: 4, activeOrders: 2, purchasedGrams: 2000, totalSpentMinor: 13000 });
    const history = await request("/api/buyer/payment-history?status=succeeded", { token: buyer.token });
    assert.equal(history.status, 200);
    assert.equal(history.body.payments.length, 2);
    assert.equal(history.body.revenueMinor, 13000);
    assert.ok(history.body.payments.every(payment => payment.status === "succeeded" && payment.transactionId && !("buyer" in payment)));
    assert.equal((await request("/api/buyer/payment-history?status=invalid", { token: buyer.token })).status, 400);
    assert.equal((await request("/api/buyer/payment-history?page=-1", { token: buyer.token })).status, 400);
    assert.equal((await request("/api/buyer/payment-history?page=2", { token: buyer.token })).body.payments.length, 0);
    assert.equal((await request("/api/buyer/dashboard")).status, 401);
    assert.equal((await request("/api/admin/transactions", { token: buyer.token })).status, 403);
    const operatorDashboard = await request("/api/operator/dashboard", { token: owner.token });
    assert.equal(operatorDashboard.status, 200);
    assert.deepEqual(operatorDashboard.body.stats, { totalBatches: 2, openBatches: 2, purchasedGrams: 2000, revenueMinor: 13000 });
    assert.deepEqual(operatorDashboard.body.chart, [{ label: "Other", amountMinor: 13000 }]);
    const otherDashboard = await request("/api/operator/dashboard", { token: other.token });
    assert.equal(otherDashboard.status, 200);
    assert.deepEqual(otherDashboard.body.stats, { totalBatches: 0, openBatches: 0, purchasedGrams: 0, revenueMinor: 0 });
    const base = "/api/operator/batches/";
    const path = base + batchIds[0].toHexString();
    const cancelPath = base + batchIds[1].toHexString();
    const update = (path, status, updatedAt, token = owner.token) => request(path, { method: "PATCH", token, body: { status, expectedUpdatedAt: updatedAt } });
    assert.equal((await request(path + "/orders", { token: other.token })).status, 404);
    assert.equal((await request(path + "/orders", { token: buyer.token })).status, 403);
    const listing = await request(path + "/orders", { token: owner.token });
    assert.equal(listing.status, 200);
    assert.equal(listing.body.summary.soldGrams, 1000);
    assert.equal(listing.body.summary.revenueMinor, 6500);
    assert.equal(listing.body.orders.find(order => order.id === pending.id.toString()).fulfillment, null);
    assert.equal((await update(path, "delivered", now.toISOString())).status, 409);

    const dispatched = await update(path, "dispatched", now.toISOString());
    assert.equal(dispatched.status, 200, JSON.stringify(dispatched.body));
    assert.equal(dispatched.body.batch.availableQuantityGrams, 4000);
    const statusOf = async id => (await db.collection(COLLECTIONS.orders).findOne({ _id: id })).status;
    assert.equal(await statusOf(paid.id), "out_for_delivery");
    assert.equal(await statusOf(pending.id), "cancelled");
    assert.equal((await update(path, "cancelled", dispatched.body.batch.updatedAt)).status, 409);
    const delivered = await update(path, "delivered", dispatched.body.batch.updatedAt);
    assert.equal(delivered.status, 200);
    assert.equal(await statusOf(paid.id), "completed");

    const cancelled = await update(cancelPath, "cancelled", now.toISOString());
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.equal(cancelled.body.batch.availableQuantityGrams, 5000);
    assert.equal(await statusOf(cancelledPaid.id), "cancelled");
    assert.equal(await statusOf(cancelledPending.id), "cancelled");
    assert.equal(await db.collection(COLLECTIONS.refunds).countDocuments({ paymentId: cancelledPaid.paymentId, status: "requested" }), 1);
    verified.set(cancelledPending.reference, { status: "succeeded", transactionId: randomUUID() });
    await paymentService.callback("sslcommerz", cancelledPending.reference);
    assert.equal(await statusOf(cancelledPending.id), "cancelled");
    assert.equal(await db.collection(COLLECTIONS.refunds).countDocuments({ paymentId: cancelledPending.paymentId, status: "requested" }), 1);
    await paymentService.callback("sslcommerz", cancelledPending.reference);
    assert.equal(await db.collection(COLLECTIONS.refunds).countDocuments({ paymentId: cancelledPending.paymentId }), 1);
    const buyerOrders = await request("/api/buyer/orders?status=cancelled", { token: buyer.token });
    assert.equal(buyerOrders.status, 200);
    assert.equal(buyerOrders.body.orders.find(order => order.id === cancelledPaid.id.toString()).paymentStatus, "refund_pending");
    const refundedHistory = await request("/api/buyer/payment-history?status=succeeded", { token: buyer.token });
    assert.equal(refundedHistory.body.payments.find(payment => payment.id === cancelledPaid.paymentId.toString()).refundStatus, "requested");

    await db.collection("user").updateOne({ email: emails[1] }, { $set: { role: "buyer", operatorVerified: false } });
    const secondBuyerToken = await request("/api/auth/token", { cookie: other.cookie });
    assert.equal(secondBuyerToken.status, 200);
    const emptyDashboard = await request("/api/buyer/dashboard", { token: secondBuyerToken.body.token });
    assert.equal(emptyDashboard.status, 200);
    assert.deepEqual(emptyDashboard.body.stats, { totalOrders: 0, activeOrders: 0, purchasedGrams: 0, totalSpentMinor: 0 });
    assert.equal((await request("/api/buyer/payment-history", { token: secondBuyerToken.body.token })).body.payments.length, 0);
    await db.collection("user").updateOne({ email: emails[1] }, { $set: { role: "admin" } });
    const adminToken = await request("/api/auth/token", { cookie: other.cookie });
    assert.equal(adminToken.status, 200);
    const adminDashboard = await request("/api/admin/dashboard", { token: adminToken.body.token });
    assert.equal(adminDashboard.status, 200);
    assert.ok(adminDashboard.body.stats.revenueMinor >= 19500);
    const adminHistory = await request("/api/admin/transactions?status=succeeded", { token: adminToken.body.token });
    assert.equal(adminHistory.status, 200);
    assert.ok(adminHistory.body.revenueMinor >= 19500);
    assert.ok(adminHistory.body.payments.some(payment => payment.id === paid.paymentId.toString() && payment.operator === "Temporary fulfillment farm" && payment.buyer === "Test buyer"));
    const batchDirectory = "/api/admin/batches";
    assert.equal((await request(batchDirectory)).status, 401);
    assert.equal((await request(batchDirectory, { token: buyer.token })).status, 403);
    assert.equal((await request(batchDirectory, { token: owner.token })).status, 403);
    const adminRequest = (path, options = {}) => request(path, { ...options, token: adminToken.body.token });
    const deliveredBatches = await adminRequest(batchDirectory + "?status=delivered&q=" + batchIds[0].toHexString());
    assert.equal(deliveredBatches.status, 200);
    assert.equal(deliveredBatches.body.pagination.total, 1);
    assert.equal(deliveredBatches.body.batches[0].id, batchIds[0].toHexString());
    assert.equal(deliveredBatches.body.batches[0].soldGrams, 1000);
    assert.equal(deliveredBatches.body.batches[0].farmName, "Temporary fulfillment farm");
    assert.equal(deliveredBatches.body.batches[0].availableQuantityGrams, 4000);
    const cancelledBatches = await adminRequest(batchDirectory + "?status=cancelled&q=" + batchIds[1].toHexString());
    assert.equal(cancelledBatches.status, 200);
    assert.equal(cancelledBatches.body.batches[0].soldGrams, 0);
    assert.equal((await adminRequest(batchDirectory + "?status=invalid")).status, 400);
    assert.equal((await adminRequest(batchDirectory, { method: "POST", body: {} })).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    const filter = { orderId: { $in: orderIds } };
    for (const collection of [COLLECTIONS.refunds, COLLECTIONS.paymentCheckouts, COLLECTIONS.payments]) await db.collection(collection).deleteMany(filter);
    await db.collection(COLLECTIONS.orders).deleteMany({ _id: { $in: orderIds } });
    await db.collection(COLLECTIONS.batches).deleteMany({ _id: { $in: batchIds } });
    const users = await db.collection("user").find({ email: { $in: emails } }).toArray();
    const userIds = users.map(user => user._id.toString());
    const ids = userIds.flatMap(databaseIds);
    await db.collection(COLLECTIONS.operators).deleteMany({ userId: { $in: userIds } });
    await db.collection("session").deleteMany({ userId: { $in: ids } });
    await db.collection("account").deleteMany({ userId: { $in: ids } });
    await db.collection("user").deleteMany({ _id: { $in: ids }, email: { $in: emails } });
    await client.close();
  }
});
