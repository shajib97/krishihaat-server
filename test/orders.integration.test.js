import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { ObjectId } from "mongodb";
import { createApp } from "../src/app.js";
import { createAuth } from "../src/config/auth.js";
import { connectDatabase } from "../src/config/database.js";
import { COLLECTIONS } from "../src/config/domain-models.js";
import { readConfig } from "../src/config/env.js";
import { databaseIds } from "../src/modules/account/account.js";
import { expirePendingReservations } from "../src/modules/orders/reservation-expiry.js";
import { calculateOrderTotal } from "../src/modules/orders/order-validation.js";

test("preorder totals use exact minor units", () => {
  assert.equal(calculateOrderTotal(1250, 6575), 8219);
  assert.equal(calculateOrderTotal(1250, 6575, 1000), 9219);
  assert.throws(() => calculateOrderTotal(1000, 6575, -1));
  assert.equal(calculateOrderTotal(1000, 6575), 6575);
  assert.equal(calculateOrderTotal(500, 1), 1);
  assert.throws(() => calculateOrderTotal(1, 1), /invalid order total/);
  assert.throws(() => calculateOrderTotal(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER), /invalid order total/);
});

test("buyer preorders reserve stock atomically and release expired reservations once", {
  skip: process.env.RUN_ORDER_INTEGRATION_TESTS !== "1",
}, async () => {
  const configured = readConfig();
  const config = { ...configured, email: { ...configured.email, requireVerification: false } };
  const { client, db } = await connectDatabase(config);
  const auth = createAuth({ client, db, config, sendEmail: null });
  const server = createApp({ auth, db, trustedOrigins: config.trustedOrigins }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const suffix = randomUUID();
  const emails = ["buyer", "other", "operator"].map((type) => "kh-preorder-" + type + "-" + suffix + "@example.com");
  const password = "Test!" + randomUUID();
  const cropId = new ObjectId();
  const batchId = new ObjectId();
  const resource = "/api/buyer/orders";

  async function request(path, { method = "GET", body, cookie, token } = {}) {
    const headers = { Origin: config.clientUrl };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (cookie) headers.Cookie = cookie;
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch(origin + path, {
      method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json(), cookie: response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ") };
  }

  async function register(email, requestedRole) {
    const result = await request("/api/auth/sign-up/email", { method: "POST", body: { name: "Temporary preorder test", email, password, requestedRole } });
    assert.equal(result.status, 200);
    return { cookie: result.cookie, id: result.body.user.id };
  }

  async function tokenFor(account) {
    const response = await request("/api/auth/token", { cookie: account.cookie });
    assert.equal(response.status, 200);
    return response.body.token;
  }

  try {
    const buyer = await register(emails[0], "buyer");
    const other = await register(emails[1], "buyer");
    const operator = await register(emails[2], "operator");
    const buyerToken = await tokenFor(buyer);
    const otherToken = await tokenFor(other);
    await db.collection("user").updateOne({ email: emails[2] }, { $set: { operatorVerified: true } });
    const operatorToken = await tokenFor(operator);
    const now = new Date();
    await db.collection(COLLECTIONS.operators).insertOne({
      userId: operator.id, farmName: "Temporary preorder farm " + suffix, district: "Bogura",
      status: "verified", createdAt: now, updatedAt: now,
    });
    await db.collection(COLLECTIONS.crops).insertOne({
      _id: cropId, slug: "preorder-crop-" + suffix, name: "Temporary preorder crop " + suffix,
      category: "Vegetables", description: "Temporary reservation fixture.", status: "active", createdAt: now, updatedAt: now,
    });
    await db.collection(COLLECTIONS.batches).insertOne({
      _id: batchId, slug: "preorder-batch-" + suffix, cropId, operatorId: operator.id, district: "Bogura",
      expectedHarvestAt: new Date(now.getTime() + 86400000 * 2), totalQuantityGrams: 10000,
      availableQuantityGrams: 10000, priceMinorPerKg: 6575, minimumOrderGrams: 1000, deliveryFeeMinor: 1000, currency: "BDT", status: "open", createdAt: now, updatedAt: now,
    });

    const stock = async () => (await db.collection(COLLECTIONS.batches).findOne({ _id: batchId })).availableQuantityGrams;
    const buyerRequest = (path, options = {}) => request(path, { ...options, token: buyerToken });
    const payload = {
      requestId: randomUUID(), batchId: batchId.toString(), quantityGrams: 1250, expectedPriceMinorPerKg: 6575, expectedDeliveryFeeMinor: 1000,
      fulfillment: { method: "delivery", contactName: "Temporary recipient", contactPhone: "+8801000000000", address: "Temporary delivery address." },
    };
    const place = (data) => buyerRequest(resource, { method: "POST", body: data });

    assert.equal((await request(resource)).status, 401);
    assert.equal((await request(resource, { token: operatorToken, method: "POST", body: payload })).status, 403);
    assert.equal((await place({ ...payload, buyerId: other.id })).status, 400);
    assert.equal((await place({ ...payload, totalMinor: 1 })).status, 400);
    assert.equal((await place({ ...payload, quantityGrams: 0 })).status, 400);
    assert.equal((await place({ ...payload, quantityGrams: 999 })).status, 400);
    assert.equal((await place({ ...payload, expectedDeliveryFeeMinor: 0 })).status, 409);
    assert.equal((await place({ ...payload, expectedPriceMinorPerKg: 1 })).status, 409);
    assert.equal((await place({ ...payload, fulfillment: { ...payload.fulfillment, address: "" } })).status, 400);
    assert.equal(await stock(), 10000);

    const created = await place(payload);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const order = created.body.order;
    assert.equal(order.status, "pending_payment");
    assert.equal(order.totalMinor, 9219);
    assert.equal(order.deliveryFeeMinor, 1000);
    assert.equal(order.quantityGrams, 1250);
    assert.equal(order.currency, "BDT");
    assert.equal(order.cropId, cropId.toString());
    assert.ok(Date.parse(order.expiresAt) > Date.now());
    assert.equal(await stock(), 8750);
    assert.equal((await place(payload)).status, 200);
    assert.equal((await place({ ...payload, quantityGrams: 2000 })).status, 409);
    assert.equal(await stock(), 8750);
    assert.equal((await request(resource + "/" + order.id, { token: otherToken })).status, 404);
    assert.equal((await request(resource, { token: otherToken })).body.pagination.total, 0);
    assert.equal((await buyerRequest(resource + "/" + order.id)).body.order.fulfillment.address, payload.fulfillment.address);
    assert.equal((await buyerRequest(resource + "?status=pending_payment")).body.pagination.total, 1);
    assert.equal((await buyerRequest(resource + "?buyerId=" + other.id)).status, 400);

    // Two distinct requests compete for the same remaining capacity.
    const competing = { ...payload, quantityGrams: 6000, expectedDeliveryFeeMinor: 0, fulfillment: { method: "collection", contactName: "Temporary recipient", contactPhone: "+8801000000000" } };
    const outcomes = await Promise.all([place({ ...competing, requestId: randomUUID() }), place({ ...competing, requestId: randomUUID() })]);
    assert.deepEqual(outcomes.map((result) => result.status).sort(), [201, 409]);
    assert.equal(outcomes.find(result => result.status === 201).body.order.deliveryFeeMinor, 0);
    assert.equal(await stock(), 2750);

    const repeat = { ...payload, requestId: randomUUID(), quantityGrams: 1000 };
    const retries = await Promise.all([place(repeat), place(repeat)]);
    assert.deepEqual(retries.map((result) => result.status).sort(), [200, 201]);
    assert.equal(retries[0].body.order.id, retries[1].body.order.id);
    assert.equal(await stock(), 1750);

    // Expiring the reservations concurrently must return all stock exactly once.
    await db.collection(COLLECTIONS.orders).updateMany({ batchId, buyerId: buyer.id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await Promise.all([
      expirePendingReservations(db, { batchId }),
      expirePendingReservations(db, { batchId }),
    ]);
    assert.equal(await stock(), 10000);
    const expired = await buyerRequest(resource + "?status=expired");
    assert.equal(expired.body.pagination.total, 3);
    assert.equal((await place(payload)).body.order.status, "expired");
    assert.equal(await stock(), 10000);

    await db.collection(COLLECTIONS.crops).updateOne({ _id: cropId }, { $set: { status: "archived" } });
    assert.equal((await place({ ...payload, requestId: randomUUID() })).status, 409);
    assert.equal(await stock(), 10000);
    await db.collection(COLLECTIONS.crops).updateOne({ _id: cropId }, { $set: { status: "active" } });
    await db.collection("user").updateOne({ email: emails[2] }, { $set: { operatorVerified: false } });
    assert.equal((await place({ ...payload, requestId: randomUUID() })).status, 409);
    assert.equal(await stock(), 10000);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    try {
      await db.collection(COLLECTIONS.orders).deleteMany({ batchId });
      await db.collection(COLLECTIONS.batches).deleteOne({ _id: batchId });
      await db.collection(COLLECTIONS.crops).deleteOne({ _id: cropId });
      const users = await db.collection("user").find({ email: { $in: emails } }).toArray();
      const userIds = users.map((user) => user._id.toString());
      const ids = userIds.flatMap(databaseIds);
      if (ids.length) {
        await db.collection(COLLECTIONS.operators).deleteMany({ userId: { $in: userIds } });
        await db.collection("session").deleteMany({ userId: { $in: ids } });
        await db.collection("account").deleteMany({ userId: { $in: ids } });
        await db.collection("user").deleteMany({ _id: { $in: ids } });
      }
    } finally {
      await client.close();
    }
  }
});
