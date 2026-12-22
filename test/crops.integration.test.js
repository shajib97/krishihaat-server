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

test("admin crop CRUD, catalog queries and archival preserve data integrity", {
  skip: process.env.RUN_CROP_INTEGRATION_TESTS !== "1",
}, async () => {
  const configured = readConfig();
  const config = { ...configured, email: { ...configured.email, requireVerification: false } };
  const { client, db } = await connectDatabase(config);
  const auth = createAuth({ client, db, config, sendEmail: null });
  const server = createApp({ auth, db, trustedOrigins: config.trustedOrigins }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const suffix = randomUUID();
  const adminEmail = "krishi-crop-admin-" + suffix + "@example.com";
  const operatorEmail = "krishi-crop-operator-" + suffix + "@example.com";
  const password = "Test!" + randomUUID();
  const firstSlug = "temporary-crop-" + suffix;
  const secondSlug = "temporary-fruit-" + suffix;
  const batchSlug = "temporary-batch-" + suffix;

  async function request(path, { method = "GET", body, cookie, token } = {}) {
    const headers = { Origin: config.clientUrl };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (cookie) headers.Cookie = cookie;
    if (token) headers.Authorization = "Bearer " + token;
    const result = await fetch(base + path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return {
      status: result.status,
      body: await result.json(),
      cookie: result.headers.getSetCookie().map((value) => value.split(";")[0]).join("; "),
    };
  }

  async function register(email, requestedRole) {
    const result = await request("/api/auth/sign-up/email", {
      method: "POST",
      body: { name: "Temporary catalog test", email, password, requestedRole },
    });
    assert.equal(result.status, 200);
    return result;
  }

  async function tokenFor(cookie) {
    const result = await request("/api/auth/token", { cookie });
    assert.equal(result.status, 200);
    return result.body.token;
  }

  const route = "/api/admin/crops";
  try {
    const buyer = await register(adminEmail, "buyer");
    const buyerToken = await tokenFor(buyer.cookie);
    const operator = await register(operatorEmail, "operator");
    const operatorToken = await tokenFor(operator.cookie);
    assert.equal((await request(route)).status, 401);
    assert.equal((await request(route, { token: buyerToken })).status, 403);
    assert.equal((await request(route, { token: operatorToken, method: "POST", body: {} })).status, 403);

    // Promote only the uniquely named test account to exercise the admin guard.
    await db.collection("user").updateOne({ email: adminEmail }, { $set: { role: "admin" } });
    assert.equal((await request(route, { token: buyerToken })).status, 401);
    const token = await tokenFor(buyer.cookie);
    const admin = (path, options = {}) => request(path, { ...options, token });

    const payload = {
      name: "Temporary crop " + suffix,
      category: "Vegetables",
      season: "November to February",
      description: "Temporary API integration crop.",
      imageUrl: "/images/vegetables.webp",
    };
    assert.equal((await admin(route, { method: "POST", body: { ...payload, status: "unknown" } })).status, 400);
    assert.equal((await admin(route, { method: "POST", body: { ...payload, imageUrl: "javascript:alert(1)" } })).status, 400);
    assert.equal((await admin(route, { method: "POST", body: { ...payload, createdAt: new Date() } })).status, 400);
    const first = await admin(route, { method: "POST", body: payload });
    assert.equal(first.status, 201);
    assert.equal(first.body.crop.slug, firstSlug);
    assert.equal(first.body.crop.status, "draft");
    assert.equal(first.body.crop.category, "Vegetable");
    assert.equal(first.body.crop.season, payload.season);
    assert.equal(first.body.crop.batchCount, 0);
    assert.equal((await admin(route, { method: "POST", body: payload })).status, 409);

    const second = await admin(route, { method: "POST", body: {
      ...payload, name: "Temporary spice " + suffix, slug: secondSlug, category: "Spice", status: "active",
    } });
    assert.equal(second.status, 201);
    assert.equal(second.body.crop.category, "Spice");

    const firstId = new ObjectId(first.body.crop.id);
    await db.collection(COLLECTIONS.batches).insertOne({
      slug: batchSlug,
      cropId: firstId,
      operatorId: operator.body.user.id,
      district: "Bogura",
      expectedHarvestAt: new Date(Date.now() + 86400000),
      totalQuantityGrams: 10000,
      availableQuantityGrams: 10000,
      priceMinorPerKg: 6500,
      currency: "BDT",
      status: "draft",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const page = await admin(route + "?q=" + suffix + "&limit=1&page=2");
    assert.equal(page.status, 200);
    assert.equal(page.body.pagination.page, 2);
    assert.equal(page.body.pagination.total, 2);
    assert.equal(page.body.pagination.totalPages, 2);
    assert.equal(page.body.crops.length, 1);
    assert.ok(page.body.summary.total >= 2);
    const filtered = await admin(route + "?q=" + suffix + "&category=Vegetables&status=draft");
    assert.equal(filtered.body.crops.length, 1);
    assert.equal(filtered.body.crops[0].id, first.body.crop.id);
    assert.equal(filtered.body.crops[0].batchCount, 1);
    const literal = await admin(route + "?q=" + encodeURIComponent(suffix + ".*"));
    assert.equal(literal.body.pagination.total, 0);
    assert.equal((await admin(route + "?limit=51")).status, 400);
    assert.equal((await admin(route + "?status%5B%24ne%5D=archived")).status, 400);
    assert.equal((await admin(route + "/invalid")).status, 400);
    assert.equal((await admin(route + "/" + new ObjectId())).status, 404);

    const detailPath = route + "/" + first.body.crop.id;
    assert.equal((await admin(detailPath)).body.crop.batchCount, 1);
    const edited = await admin(detailPath, { method: "PATCH", body: {
      name: "Updated crop " + suffix, status: "active", imageUrl: null, season: "Winter",
    } });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.crop.slug, firstSlug);
    assert.equal(edited.body.crop.status, "active");
    assert.equal(edited.body.crop.imageUrl, null);
    assert.equal(edited.body.crop.season, "Winter");
    assert.equal((await admin(detailPath, { method: "PATCH", body: { slug: secondSlug } })).status, 409);
    assert.equal((await admin(detailPath, { method: "PATCH", body: { batchCount: 99 } })).status, 400);
    assert.equal((await admin(detailPath, { method: "PATCH", body: {} })).status, 400);

    assert.equal((await admin(detailPath, { method: "DELETE" })).status, 409);
    const archived = await admin(detailPath, { method: "PATCH", body: { status: "archived" } });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.crop.status, "archived");
    assert.equal(archived.body.crop.batchCount, 1);
    const repeated = await admin(detailPath, { method: "PATCH", body: { status: "archived" } });
    assert.equal(repeated.body.crop.status, "archived");
    const unusedPath = route + "/" + second.body.crop.id;
    assert.equal((await admin(unusedPath, { method: "DELETE" })).status, 200);
    assert.equal((await admin(unusedPath)).status, 404);
    assert.equal((await admin(detailPath)).body.crop.id, first.body.crop.id);
    assert.equal(await db.collection(COLLECTIONS.batches).countDocuments({ slug: batchSlug, cropId: firstId }), 1);
    const restored = await admin(detailPath, { method: "PATCH", body: { status: "draft" } });
    assert.equal(restored.body.crop.status, "draft");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await db.collection(COLLECTIONS.batches).deleteOne({ slug: batchSlug });
    await db.collection(COLLECTIONS.crops).deleteMany({ slug: { $in: [firstSlug, secondSlug] } });
    const users = await db.collection("user").find({ email: { $in: [adminEmail, operatorEmail] } }).toArray();
    const ids = users.flatMap((user) => {
      const id = user._id.toString();
      return ObjectId.isValid(id) ? [id, new ObjectId(id)] : [id];
    });
    if (ids.length) {
      await db.collection("session").deleteMany({ userId: { $in: ids } });
      await db.collection("account").deleteMany({ userId: { $in: ids } });
      await db.collection("user").deleteMany({ _id: { $in: ids } });
    }
    await client.close();
  }
});
