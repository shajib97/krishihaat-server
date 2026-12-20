import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { connectDatabase } from "../src/config/database.js";
import { initializeDomainDatabase } from "../src/config/domain-database.js";
import { COLLECTIONS, domainModels } from "../src/config/domain-models.js";
import { readConfig } from "../src/config/env.js";

test("business model validation, uniqueness, inventory and idempotent initialization", {
  skip: process.env.RUN_DOMAIN_INTEGRATION_TESTS !== "1",
}, async () => {
  const { client, db } = await connectDatabase(readConfig());
  const insertedIds = new Map();
  const suffix = randomUUID();
  const now = new Date();
  const expectedHarvestAt = new Date(now.getTime() + 86400000);
  const operatorId = "test-operator-" + suffix;
  const buyerId = "test-buyer-" + suffix;

  function insert(collection, data) {
    const id = new ObjectId();
    if (!insertedIds.has(collection)) insertedIds.set(collection, []);
    insertedIds.get(collection).push(id);
    return db.collection(collection).insertOne({ _id: id, createdAt: now, updatedAt: now, ...data });
  }

  const invalid = (promise) => assert.rejects(promise, (error) => error.code === 121);
  const duplicate = (promise) => assert.rejects(promise, (error) => error.code === 11000);

  try {
    await initializeDomainDatabase(db);
    for (const model of domainModels) {
      const indexes = await db.collection(model.name).listIndexes().toArray();
      for (const index of model.indexes) {
        assert.ok(indexes.some((stored) => stored.name === index.name), "Missing index " + index.name);
      }
    }

    const crop = {
      slug: "test-crop-" + suffix,
      name: "Temporary crop",
      category: "Vegetables",
      description: "Temporary database validation fixture.",
      status: "draft",
    };
    const { insertedId: cropId } = await insert(COLLECTIONS.crops, crop);
    await duplicate(insert(COLLECTIONS.crops, crop));
    await invalid(insert(COLLECTIONS.crops, { ...crop, slug: "invalid-" + suffix, category: "Unknown" }));
    await invalid(insert(COLLECTIONS.crops, { ...crop, slug: "unexpected-" + suffix, extra: true }));

    const operator = {
      userId: operatorId,
      farmName: "Temporary farm",
      district: "Bogura",
      status: "pending",
    };
    await insert(COLLECTIONS.operators, operator);
    await duplicate(insert(COLLECTIONS.operators, operator));

    const batch = {
      slug: "test-batch-" + suffix,
      cropId,
      operatorId,
      district: "Bogura",
      expectedHarvestAt,
      totalQuantityGrams: 10000,
      availableQuantityGrams: 5000,
      priceMinorPerKg: 6500,
      currency: "BDT",
      status: "draft",
    };
    const { insertedId: batchId } = await insert(COLLECTIONS.batches, batch);
    await invalid(db.collection(COLLECTIONS.batches).updateOne({ _id: batchId }, { $set: { availableQuantityGrams: 11000 } }));
    await invalid(db.collection(COLLECTIONS.batches).updateOne({ _id: batchId }, { $set: { availableQuantityGrams: -1 } }));
    await invalid(db.collection(COLLECTIONS.batches).updateOne({ _id: batchId }, { $set: { priceMinorPerKg: 65.5 } }));
    assert.equal((await db.collection(COLLECTIONS.batches).findOne({ _id: batchId })).availableQuantityGrams, 5000);

    const order = {
      orderNumber: "TEST-" + suffix,
      buyerId,
      operatorId,
      batchId,
      cropId,
      cropName: crop.name,
      expectedHarvestAt,
      quantityGrams: 2000,
      priceMinorPerKg: 6500,
      totalMinor: 13000,
      currency: "BDT",
      fulfillment: { method: "collection", contactName: "Test buyer", contactPhone: "+8801000000000" },
      status: "pending_payment",
    };
    const { insertedId: orderId } = await insert(COLLECTIONS.orders, order);
    await duplicate(insert(COLLECTIONS.orders, order));
    await invalid(insert(COLLECTIONS.orders, { ...order, orderNumber: "INVALID-" + suffix,
      fulfillment: { ...order.fulfillment, method: "delivery" } }));

    const payment = {
      orderId,
      provider: "sslcommerz",
      merchantReference: "attempt-a-" + suffix,
      amountMinor: order.totalMinor,
      currency: "BDT",
      status: "pending",
    };
    const { insertedId: paymentId } = await insert(COLLECTIONS.payments, payment);
    const { insertedId: secondPaymentId } = await insert(COLLECTIONS.payments, { ...payment, merchantReference: "attempt-b-" + suffix });
    await db.collection(COLLECTIONS.payments).updateOne({ _id: paymentId }, { $set: { providerTransactionId: "processor-" + suffix } });
    await duplicate(db.collection(COLLECTIONS.payments).updateOne({ _id: secondPaymentId }, { $set: { providerTransactionId: "processor-" + suffix } }));
    await insert(COLLECTIONS.payments, { ...payment, provider: "stripe", merchantReference: "stripe-" + suffix });

    const refund = {
      orderId,
      paymentId,
      reference: "refund-" + suffix,
      amountMinor: order.totalMinor,
      currency: "BDT",
      status: "requested",
    };
    await insert(COLLECTIONS.refunds, refund);
    await duplicate(insert(COLLECTIONS.refunds, refund));
  } finally {
    for (const [collection, ids] of [...insertedIds].reverse()) {
      await db.collection(collection).deleteMany({ _id: { $in: ids } });
    }
    await client.close();
  }
});
