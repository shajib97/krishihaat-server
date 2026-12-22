import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { assistantListings } from "../src/modules/ai/assistant.routes.js";
import { createApp } from "../src/app.js";
import { createAuth } from "../src/config/auth.js";
import { connectDatabase } from "../src/config/database.js";
import { COLLECTIONS } from "../src/config/domain-models.js";
import { readConfig } from "../src/config/env.js";

test("public marketplace lists only eligible harvests and supports bounded filters and details", {
  skip: process.env.RUN_MARKETPLACE_INTEGRATION_TESTS !== "1",
}, async () => {
  const config = readConfig();
  const { client, db } = await connectDatabase(config);
  const auth = createAuth({ client, db, config, sendEmail: null });
  const server = createApp({ auth, db, trustedOrigins: config.trustedOrigins }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const suffix = randomUUID();
  const prefix = "/api/marketplace";
  const now = new Date();
  const tracked = new Map();

  function insert(collection, fields) {
    const id = new ObjectId();
    if (!tracked.has(collection)) tracked.set(collection, []);
    tracked.get(collection).push(id);
    return db.collection(collection).insertOne({ ...fields, _id: id, createdAt: now, updatedAt: now }).then(() => id);
  }

  async function request(path, method = "GET") {
    const response = await fetch(origin + path, { method });
    return { status: response.status, body: await response.json(), cache: response.headers.get("cache-control") };
  }

  async function farm(label, status, verified, role = "operator") {
    const userId = await insert("user", {
      name: "Temporary marketplace test", email: label + "-" + suffix + "@example.com",
      role, operatorVerified: verified, emailVerified: true,
    });
    const profileId = await insert(COLLECTIONS.operators, {
      userId: userId.toString(), farmName: label + " farm " + suffix, district: "Bogura",
      status, address: "Private test address", contactPhone: "+8801000000000",
      reviewNote: "Private reviewer note",
    });
    return { userId: userId.toString(), profileId, accountId: userId };
  }

  async function crop(label, category, status) {
    return insert(COLLECTIONS.crops, {
      slug: label + "-" + suffix, name: label + " crop " + suffix, category,
      description: "Public crop description.", imageUrl: "/images/vegetables.webp", status,
    });
  }

  let counter = 0;
  async function batch(cropId, operatorId, overrides = {}) {
    const slug = "market-test-" + suffix + "-" + (++counter);
    const id = await insert(COLLECTIONS.batches, {
      slug, cropId, operatorId, district: "Bogura", status: "open", currency: "BDT",
      totalQuantityGrams: 10000, availableQuantityGrams: 7000, priceMinorPerKg: 6500,
      expectedHarvestAt: new Date(now.getTime() + 86400000 * 4),
      description: "Public batch description.", ...overrides,
    });
    return { id, slug };
  }

  try {
    const verified = await farm("verified", "verified", true);
    const pending = await farm("pending", "pending", false);
    const revoked = await farm("revoked", "verified", false);
    const wrongRole = await farm("buyer", "verified", true, "buyer");
    const activeVegetable = await crop("vegetable", "Vegetables", "active");
    const activeFruit = await crop("fruit", "Fruits", "active");
    const archived = await crop("archived", "Vegetables", "archived");
    const draftCrop = await crop("draft", "Vegetables", "draft");
    const first = await batch(activeVegetable, verified.userId, { title: "Early harvest " + suffix, imageUrl: "/images/tomatoes-ripe.webp" });
    const second = await batch(activeFruit, verified.userId, {
      district: "Rajshahi", priceMinorPerKg: 8500, expectedHarvestAt: new Date(now.getTime() + 86400000 * 2),
    });
    const third = await batch(activeVegetable, verified.userId, { priceMinorPerKg: 3500 });
    const soldOut = await batch(activeVegetable, verified.userId, { availableQuantityGrams: 0 });
    const hidden = [
      await batch(activeVegetable, verified.userId, { status: "draft" }),
      await batch(activeVegetable, verified.userId, { status: "closed" }),
      await batch(activeVegetable, verified.userId, { status: "harvested" }),
      await batch(activeVegetable, verified.userId, { status: "cancelled" }),
      await batch(activeVegetable, verified.userId, { expectedHarvestAt: new Date("2000-01-01T00:00:00.000Z") }),
      await batch(archived, verified.userId),
      await batch(draftCrop, verified.userId),
      await batch(activeVegetable, pending.userId),
      await batch(activeVegetable, revoked.userId),
      await batch(activeVegetable, wrongRole.userId),
      await batch(activeVegetable, new ObjectId().toString()),
      await batch(new ObjectId(), verified.userId),
    ];
    const assistant = await assistantListings(db, suffix);
    const testListings = assistant.filter(row => row.slug.includes(suffix));
    assert.deepEqual(new Set(testListings.map(row => row.slug)), new Set([first.slug, second.slug, third.slug]));
    for (const row of testListings) {
      assert.deepEqual(Object.keys(row).sort(), ["availableQuantityGrams", "category", "cropName", "district", "expectedHarvestAt", "farmName", "priceMinorPerKg", "slug"]);
      assert.ok(!hidden.some(hiddenBatch => hiddenBatch.slug === row.slug) && row.slug !== soldOut.slug);
    }
    const search = "?q=" + encodeURIComponent(suffix);

    const listing = await request(prefix + "/harvests" + search + "&limit=2&sort=upcoming");
    assert.equal(listing.status, 200, JSON.stringify(listing.body));
    assert.equal(listing.cache, "no-store");
    assert.equal(listing.body.pagination.total, 4);
    assert.equal(listing.body.pagination.totalPages, 2);
    assert.equal(listing.body.harvests[0].id, second.id.toString());
    assert.ok(listing.body.filters.districts.includes("Bogura"));
    assert.ok(listing.body.filters.districts.includes("Rajshahi"));
    const inStock = await request(prefix + "/harvests" + search + "&inStock=1");
    assert.equal(inStock.body.pagination.total, 3);
    const low = await request(prefix + "/harvests" + search + "&sort=low");
    assert.equal(low.body.pagination.limit, 9);
    assert.deepEqual(low.body.harvests.map((row) => row.id), [third, first, soldOut, second].map(({ id }) => id.toString()));
    const high = await request(prefix + "/harvests" + search + "&sort=high&category=Vegetables&district=bogura&minPriceMinor=4000&maxPriceMinor=7000");
    assert.deepEqual(high.body.harvests.map((row) => row.id), [first.id.toString(), soldOut.id.toString()]);
    const cropped = await request(prefix + "/harvests" + search + "&cropId=" + activeFruit.toString());
    assert.equal(cropped.body.pagination.total, 1);
    const clamped = await request(prefix + "/harvests" + search + "&limit=2&page=99");
    assert.equal(clamped.body.pagination.page, 2);
    assert.equal(clamped.body.harvests.length, 2);
    const literal = await request(prefix + "/harvests?q=" + encodeURIComponent(suffix + "[.*]"));
    assert.equal(literal.body.pagination.total, 0);

    const cropDirectory = await request(prefix + "/crops" + search);
    assert.equal(cropDirectory.status, 200);
    assert.equal(cropDirectory.body.pagination.limit, 12);
    assert.deepEqual(new Set(cropDirectory.body.crops.map((row) => row.id)), new Set([activeVegetable, activeFruit].map(String)));
    const detail = await request(prefix + "/harvests/" + first.slug);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.harvest.title, "Early harvest " + suffix);
    assert.equal(detail.body.harvest.imageUrl, "/images/tomatoes-ripe.webp");
    assert.equal(detail.body.harvest.crop.category, "Vegetable");
    assert.equal(detail.body.harvest.operatorName, "Temporary marketplace test");
    assert.equal(detail.body.harvest.farmName, "verified farm " + suffix);
    assert.equal(detail.body.harvest.availableQuantityGrams, 7000);
    assert.equal(detail.body.harvest.minimumOrderGrams, 1000);
    assert.equal(detail.body.harvest.deliveryFeeMinor, 0);
    assert.deepEqual(Object.keys(detail.body.harvest).sort(), [
      "availableQuantityGrams", "crop", "currency", "deliveryFeeMinor", "description", "district", "expectedHarvestAt",
      "farmName", "id", "imageUrl", "minimumOrderGrams", "operatorName", "priceMinorPerKg", "ratingAverage", "reviewCount",
      "slug", "title", "totalQuantityGrams",
    ]);
    assert.deepEqual(Object.keys(detail.body.harvest.crop).sort(), ["category", "description", "id", "imageUrl", "name", "season", "slug"]);
    const titleSearch = await request(prefix + "/harvests?q=" + encodeURIComponent("Early harvest " + suffix));
    assert.equal(titleSearch.body.pagination.total, 1);
    const soldOutDetail = await request(prefix + "/harvests/" + soldOut.slug);
    assert.equal(soldOutDetail.status, 200);
    assert.equal(soldOutDetail.body.harvest.availableQuantityGrams, 0);
    for (const row of hidden) assert.equal((await request(prefix + "/harvests/" + row.slug)).status, 404);
    assert.equal((await request(prefix + "/harvests?status=draft")).status, 400);
    assert.equal((await request(prefix + "/harvests?q=x&q=y")).status, 400);
    assert.equal((await request(prefix + "/harvests?sort=__proto__")).status, 400);
    assert.equal((await request(prefix + "/harvests?limit=51")).status, 400);
    assert.equal((await request(prefix + "/harvests?minPriceMinor=100&maxPriceMinor=10")).status, 400);
    assert.equal((await request(prefix + "/harvests/" + first.slug + "?includePrivate=true")).status, 400);
    assert.equal((await request(prefix + "/harvests/" + first.slug, "PATCH")).status, 404);
    assert.equal((await request("/api/admin/crops")).status, 401);

    // The public page size is nine, and a tenth matching record belongs to page two.
    const extra = [];
    for (let index = 0; index < 7; index++) {
      extra.push(await batch(activeVegetable, verified.userId, { priceMinorPerKg: 9001 + index }));
    }
    const firstPage = await request(prefix + "/harvests" + search + "&sort=low");
    const secondPage = await request(prefix + "/harvests" + search + "&sort=low&page=2");
    assert.deepEqual(firstPage.body.pagination, { page: 1, limit: 9, total: 10, totalPages: 2 });
    assert.equal(firstPage.body.harvests.length, 9);
    assert.deepEqual(secondPage.body.pagination, { page: 2, limit: 9, total: 10, totalPages: 2 });
    assert.deepEqual(secondPage.body.harvests.map(row => row.id), [extra[6].id.toString()]);
    assert.ok(!firstPage.body.harvests.some(row => row.id === extra[6].id.toString()));
    await db.collection(COLLECTIONS.batches).deleteMany({ _id: { $in: extra.map(row => row.id) } });

    await db.collection(COLLECTIONS.crops).updateOne({ _id: activeVegetable }, { $set: { status: "archived" } });
    assert.equal((await request(prefix + "/harvests/" + first.slug)).status, 404);
    assert.equal((await request(prefix + "/harvests" + search)).body.pagination.total, 1);
    await db.collection("user").updateOne({ _id: verified.accountId }, { $set: { operatorVerified: false } });
    assert.equal((await request(prefix + "/harvests/" + second.slug)).status, 404);
    assert.equal((await request(prefix + "/harvests" + search)).body.pagination.total, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    try {
      for (const [collection, ids] of [...tracked.entries()].reverse()) {
        await db.collection(collection).deleteMany({ _id: { $in: ids } });
      }
    } finally {
      await client.close();
    }
  }
});
