import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { createApp } from "../src/app.js";
import { createAuth } from "../src/config/auth.js";
import { connectDatabase } from "../src/config/database.js";
import { COLLECTIONS } from "../src/config/domain-models.js";
import { readConfig } from "../src/config/env.js";
import { databaseIds } from "../src/modules/account/account.js";

test("verified farm operators manage only their own batches and preserve reserved inventory", {
  skip: process.env.RUN_BATCH_INTEGRATION_TESTS !== "1",
}, async () => {
  const configured = readConfig();
  const config = { ...configured, email: { ...configured.email, requireVerification: false } };
  const { client, db } = await connectDatabase(config);
  const auth = createAuth({ client, db, config, sendEmail: null });
  const server = createApp({ auth, db, trustedOrigins: config.trustedOrigins }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const suffix = randomUUID();
  const emails = ["owner", "other", "admin"].map((role) => "kh-batch-" + role + "-" + suffix + "@example.com");
  const cropIds = [new ObjectId(), new ObjectId()];
  const resource = "/api/operator/batches";
  const password = "Test!" + randomUUID();

  async function request(path, { method = "GET", body, cookie, token } = {}) {
    const headers = { Origin: config.clientUrl };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (cookie) headers.Cookie = cookie;
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch(base + path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return {
      status: response.status, body: await response.json(),
      cookie: response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; "),
    };
  }

  async function register(email, requestedRole) {
    const result = await request("/api/auth/sign-up/email", {
      method: "POST", body: { name: "Temporary batch test", email, password, requestedRole },
    });
    assert.equal(result.status, 200);
    return { email, cookie: result.cookie, id: result.body.user.id };
  }

  async function tokenFor(account) {
    const result = await request("/api/auth/token", { cookie: account.cookie });
    assert.equal(result.status, 200);
    return result.body.token;
  }

  async function verify(account) {
    const now = new Date();
    await db.collection(COLLECTIONS.operators).insertOne({
      userId: account.id, farmName: "Temporary farm " + suffix, district: "Bogura",
      status: "verified", createdAt: now, updatedAt: now,
    });
    await db.collection("user").updateOne({ email: account.email }, { $set: { operatorVerified: true } });
    return tokenFor(account);
  }

  try {
    const owner = await register(emails[0], "operator");
    const other = await register(emails[1], "operator");
    const admin = await register(emails[2], "buyer");
    const ownerToken = await verify(owner);
    const pendingToken = await tokenFor(other);
    assert.equal((await request(resource, { token: pendingToken })).status, 403);
    const otherToken = await verify(other);
    await db.collection("user").updateOne({ email: admin.email }, { $set: { role: "admin" } });
    const adminToken = await tokenFor(admin);

    assert.equal((await request(resource)).status, 401);
    assert.equal((await request(resource, { token: adminToken })).status, 403);

    const now = new Date();
    const crop = { name: "Temporary crop " + suffix, category: "Vegetables", description: "Temporary batch fixture.", createdAt: now, updatedAt: now };
    await db.collection(COLLECTIONS.crops).insertMany([
      { ...crop, _id: cropIds[0], slug: "test-batch-active-" + suffix, status: "active" },
      { ...crop, _id: cropIds[1], slug: "test-batch-draft-" + suffix, status: "draft" },
    ]);

    const ownerRequest = (path, options = {}) => request(path, { ...options, token: ownerToken });
    const options = await ownerRequest(resource + "/crops?q=" + suffix);
    assert.equal(options.status, 200);
    assert.equal(options.body.pagination.total, 1);
    assert.equal(options.body.crops[0].id, cropIds[0].toString());

    const payload = {
      cropId: cropIds[0].toString(),
      title: "Test harvest " + suffix,
      district: "Rajshahi",
      imageUrl: "/images/tomatoes-ripe.webp",
      expectedHarvestAt: new Date(now.getTime() + 10 * 86400000).toISOString(),
      totalQuantityGrams: 10000, priceMinorPerKg: 6500, minimumOrderGrams: 2000, deliveryFeeMinor: 4500,
      description: "Temporary harvest.", status: "draft",
    };
    assert.equal((await ownerRequest(resource, { method: "POST", body: { ...payload, operatorId: other.id } })).status, 400);
    assert.equal((await ownerRequest(resource, { method: "POST", body: { ...payload, district: "Invalid district" } })).status, 400);
    assert.equal((await ownerRequest(resource, { method: "POST", body: { ...payload, title: "" } })).status, 400);
    assert.equal((await ownerRequest(resource, { method: "POST", body: { ...payload, availableQuantityGrams: 99999 } })).status, 400);
    assert.equal((await ownerRequest(resource, { method: "POST", body: { ...payload, priceMinorPerKg: 65.5 } })).status, 400);
    assert.equal((await ownerRequest(resource, { method: "POST", body: { ...payload, minimumOrderGrams: 10001 } })).status, 400);
    assert.equal((await ownerRequest(resource, { method: "POST", body: { ...payload, deliveryFeeMinor: -1 } })).status, 400);
    assert.equal((await ownerRequest(resource, { method: "POST", body: { ...payload, cropId: cropIds[1].toString() } })).status, 409);
    assert.equal((await ownerRequest(resource, { method: "POST", body: { ...payload, expectedHarvestAt: "2000-01-01T00:00:00.000Z" } })).status, 400);

    const created = await ownerRequest(resource, { method: "POST", body: payload });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    let batch = created.body.batch;
    assert.equal(batch.operatorId, owner.id);
    assert.equal(batch.availableQuantityGrams, 10000);
    assert.equal(batch.district, "Rajshahi");
    assert.equal(batch.title, payload.title);
    assert.equal(batch.imageUrl, payload.imageUrl);
    assert.equal(batch.currency, "BDT");
    assert.equal(batch.minimumOrderGrams, 2000);
    assert.equal(batch.deliveryFeeMinor, 4500);
    const path = resource + "/" + batch.id;

    assert.equal((await request(path, { token: otherToken })).status, 404);
    assert.equal((await request(path, { token: otherToken, method: "DELETE" })).status, 404);
    assert.equal((await request(path, { token: otherToken, method: "PATCH", body: { status: "open", expectedUpdatedAt: batch.updatedAt } })).status, 404);
    assert.equal((await request(resource, { token: otherToken })).body.pagination.total, 0);
    const listing = await ownerRequest(resource + "?status=draft&q=" + suffix + "&page=99");
    assert.equal(listing.status, 200);
    assert.equal(listing.body.pagination.total, 1);
    assert.equal(listing.body.pagination.page, 1);
    assert.equal(listing.body.summary.draft, 1);

    const update = (values, current = batch) => ownerRequest(path, { method: "PATCH", body: { ...values, expectedUpdatedAt: current.updatedAt } });
    const opened = await update({ status: "open" });
    assert.equal(opened.status, 200);
    assert.equal(opened.body.batch.status, "open");
    assert.equal((await update({ description: "Stale edit" })).status, 409);
    batch = opened.body.batch;

    // Model a reservation's atomic stock decrement without creating a real order.
    await db.collection(COLLECTIONS.batches).updateOne(
      { _id: new ObjectId(batch.id) }, { $inc: { availableQuantityGrams: -4000 } },
    );
    batch = (await ownerRequest(path)).body.batch;
    assert.equal(batch.reservedQuantityGrams, 4000);
    assert.equal((await update({ totalQuantityGrams: 3999 })).status, 409);
    assert.equal((await update({ priceMinorPerKg: 7000 })).status, 409);
    assert.equal((await update({ minimumOrderGrams: 3000 })).status, 409);
    assert.equal((await update({ deliveryFeeMinor: 9000 })).status, 409);
    assert.equal((await update({ district: "Bogura" })).status, 409);
    assert.equal((await ownerRequest(path, { method: "DELETE" })).status, 409);
    assert.equal((await update({ status: "cancelled" })).status, 409);
    const inventory = await update({ totalQuantityGrams: 12000 });
    assert.equal(inventory.status, 200);
    assert.equal(inventory.body.batch.availableQuantityGrams, 8000);
    assert.equal(inventory.body.batch.reservedQuantityGrams, 4000);
    batch = inventory.body.batch;

    const writes = await Promise.all([update({ description: "Concurrent edit one" }), update({ description: "Concurrent edit two" })]);
    assert.deepEqual(writes.map((result) => result.status).sort(), [200, 409]);
    batch = (await ownerRequest(path)).body.batch;

    // Legacy batches must retain their effective minimum when inventory changes.
    const small = await ownerRequest(resource, {
      method: "POST", body: { ...payload, totalQuantityGrams: 600, minimumOrderGrams: 600 },
    });
    assert.equal(small.status, 201);
    const legacyId = new ObjectId(small.body.batch.id);
    const legacyPath = resource + "/" + legacyId;
    await db.collection(COLLECTIONS.batches).updateOne(
      { _id: legacyId }, { $unset: { minimumOrderGrams: "", deliveryFeeMinor: "" }, $set: { availableQuantityGrams: 300 } },
    );
    let legacy = (await ownerRequest(legacyPath)).body.batch;
    assert.equal(legacy.minimumOrderGrams, 600);
    const legacyUpdate = (values) => ownerRequest(legacyPath, {
      method: "PATCH", body: { ...values, expectedUpdatedAt: legacy.updatedAt },
    });
    assert.equal((await legacyUpdate({ totalQuantityGrams: 500 })).status, 409);
    const expanded = await legacyUpdate({ totalQuantityGrams: 1500 });
    assert.equal(expanded.status, 200);
    legacy = expanded.body.batch;
    assert.equal(legacy.minimumOrderGrams, 600);
    assert.equal(legacy.availableQuantityGrams, 1200);
    assert.equal((await db.collection(COLLECTIONS.batches).findOne({ _id: legacyId })).minimumOrderGrams, 600);
    assert.equal((await legacyUpdate({ minimumOrderGrams: 1000 })).status, 409);

    const unused = await ownerRequest(resource, { method: "POST", body: { ...payload, title: "Unused harvest " + suffix } });
    assert.equal(unused.status, 201);
    const unusedPath = resource + "/" + unused.body.batch.id;
    assert.equal((await ownerRequest(unusedPath, { method: "DELETE" })).status, 200);
    assert.equal((await ownerRequest(unusedPath)).status, 404);

    const closed = await update({ status: "closed" });
    assert.equal(closed.status, 200);
    batch = closed.body.batch;
    await db.collection(COLLECTIONS.crops).updateOne({ _id: cropIds[0] }, { $set: { status: "archived" } });
    assert.equal((await update({ status: "open" })).status, 409);
    const harvested = await update({ status: "harvested" });
    assert.equal(harvested.status, 200);
    batch = harvested.body.batch;
    assert.equal((await update({ description: "Terminal edit" })).status, 409);
    assert.equal((await ownerRequest(resource + "?status=harvested")).body.summary.harvested, 1);

    await db.collection("user").updateOne({ email: owner.email }, { $set: { operatorVerified: false } });
    assert.equal((await ownerRequest(resource)).status, 401);
    assert.equal((await request(resource, { token: await tokenFor(owner) })).status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    try {
      const users = await db.collection("user").find({ email: { $in: emails } }).toArray();
      const userIds = users.map((user) => user._id.toString());
      const ids = userIds.flatMap(databaseIds);
      if (ids.length) {
        await db.collection(COLLECTIONS.batches).deleteMany({ operatorId: { $in: userIds } });
        await db.collection(COLLECTIONS.operators).deleteMany({ userId: { $in: userIds } });
        await db.collection("session").deleteMany({ userId: { $in: ids } });
        await db.collection("account").deleteMany({ userId: { $in: ids } });
        await db.collection("user").deleteMany({ _id: { $in: ids } });
      }
      await db.collection(COLLECTIONS.crops).deleteMany({ _id: { $in: cropIds } });
    } finally {
      await client.close();
    }
  }
});
