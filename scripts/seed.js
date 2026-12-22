import "dotenv/config";
import { hashPassword } from "better-auth/crypto";
import { ObjectId } from "mongodb";
import { connectDatabase } from "../src/config/database.js";
import { readConfig } from "../src/config/env.js";
import { COLLECTIONS } from "../src/config/domain-models.js";
import { initializeDomainDatabase } from "../src/config/domain-database.js";
import { legacyCropCategories } from "../src/config/crop-categories.js";

const DAY = 86400000;
const legacyCategoryByCanonical = Object.fromEntries(
  Object.entries(legacyCropCategories).map(([legacy, canonical]) => [canonical, legacy]),
);

async function ensureUser(db, { email, name, role, password, operatorVerified = false, phone, district, address }) {
  const users = db.collection("user");
  const accounts = db.collection("account");
  let user = await users.findOne({ email });
  if (!user) {
    const now = new Date();
    const id = new ObjectId();
    user = { _id: id, name, email, emailVerified: true, createdAt: now, updatedAt: now, requestedRole: role, role, operatorVerified };
    await users.insertOne(user);
    const passwordHash = await hashPassword(password);
    await accounts.insertOne({
      _id: new ObjectId(), accountId: id.toString(), providerId: "credential",
      userId: id.toString(), password: passwordHash, createdAt: now, updatedAt: now,
    });
    console.log("Created user:", email);
  } else {
    await users.updateOne({ _id: user._id }, { $set: { role, operatorVerified, emailVerified: true } });
  }
  if (phone || district || address) {
    await users.updateOne({ _id: user._id }, { $set: {
      ...(phone ? { phone } : {}), ...(district ? { district } : {}), ...(address ? { address } : {}),
    } });
  }
  return user;
}

async function ensureProfile(db, { userId, farmName, district, status = "verified", address, description }) {
  const profiles = db.collection(COLLECTIONS.operators);
  const existing = await profiles.findOne({ userId: userId.toString() });
  if (existing) {
    await profiles.updateOne({ _id: existing._id }, { $set: { status, farmName, district } });
    return existing;
  }
  const now = new Date();
  const profile = {
    _id: new ObjectId(), userId: userId.toString(), farmName, district, status,
    address, description, reviewNote: "Verified for KrishiHaat assignment demonstration.",
    reviewedBy: "seed", reviewedAt: now, createdAt: now, updatedAt: now,
  };
  await profiles.insertOne(profile);
  console.log("Created farm profile:", farmName);
  return profile;
}

async function ensureCrop(db, crop, legacy) {
  const crops = db.collection(COLLECTIONS.crops);
  const existing = await crops.findOne({ slug: crop.slug });
  if (existing) return existing;
  const now = new Date();
  const { season, category, ...rest } = crop;
  const record = {
    _id: new ObjectId(), ...rest,
    ...(legacy ? { category: legacyCategoryByCanonical[category] ?? "Grains & pulses" } : { category, season }),
    status: "active", createdAt: now, updatedAt: now,
  };
  await crops.insertOne(record);
  console.log("Created crop:", crop.name);
  return record;
}

async function ensureBatch(db, batch, legacy) {
  const batches = db.collection(COLLECTIONS.batches);
  const existing = await batches.findOne({ slug: batch.slug });
  if (existing) return existing;
  const now = new Date();
  const { title, imageUrl, ...rest } = batch;
  const record = {
    _id: new ObjectId(), currency: "BDT", minimumOrderGrams: 1000, deliveryFeeMinor: 6000,
    ...rest, ...(legacy ? {} : { title, imageUrl }), createdAt: now, updatedAt: now,
  };
  await batches.insertOne(record);
  console.log("Created batch:", batch.slug);
  return record;
}

async function ensurePaidOrder(db, { orderNumber, buyer, batch, crop, quantityGrams, status, method = "delivery", review }) {
  const orders = db.collection(COLLECTIONS.orders);
  const payments = db.collection(COLLECTIONS.payments);
  const existing = await orders.findOne({ orderNumber });
  if (existing) {
    if (review && !await db.collection(COLLECTIONS.reviews).findOne({ orderId: existing._id })) {
      await db.collection(COLLECTIONS.reviews).insertOne({
        _id: new ObjectId(), orderId: existing._id, batchId: existing.batchId, operatorId: existing.operatorId,
        buyerId: buyer._id.toString(), buyerName: buyer.name, rating: review.rating, comment: review.comment,
        createdAt: new Date(), updatedAt: new Date(),
      });
      console.log("Created review for:", orderNumber);
    }
    return existing;
  }

  const now = new Date();
  const orderId = new ObjectId();
  const priceMinorPerKg = batch.priceMinorPerKg;
  const deliveryFeeMinor = method === "delivery" ? (batch.deliveryFeeMinor ?? 0) : 0;
  const totalMinor = Math.round(priceMinorPerKg * quantityGrams / 1000) + deliveryFeeMinor;
  const merchantReference = "KH" + new ObjectId().toHexString();

  const order = {
    _id: orderId, orderNumber, buyerId: buyer._id.toString(), operatorId: batch.operatorId,
    batchId: batch._id, cropId: crop._id, cropName: crop.name,
    expectedHarvestAt: batch.expectedHarvestAt, quantityGrams, priceMinorPerKg,
    deliveryFeeMinor, totalMinor, currency: "BDT",
    fulfillment: {
      method, contactName: buyer.name, contactPhone: "+8801712345678",
      ...(method === "delivery" ? { address: "12 Lake Road, Dhanmondi, Dhaka 1205" } : {}),
    },
    status, createdAt: now, updatedAt: now,
  };
  await orders.insertOne(order);

  const payment = {
    _id: new ObjectId(), orderId, provider: "sslcommerz", merchantReference,
    providerTransactionId: "SEED-" + orderNumber, amountMinor: totalMinor, currency: "BDT",
    status: "succeeded", verifiedAt: now, createdAt: now, updatedAt: now,
  };
  await payments.insertOne(payment);
  console.log("Created paid order:", orderNumber);

  if (review) {
    const reviews = db.collection(COLLECTIONS.reviews);
    if (!await reviews.findOne({ orderId })) {
      const rnow = new Date();
      await reviews.insertOne({
        _id: new ObjectId(), orderId, batchId: batch._id, operatorId: batch.operatorId, buyerId: buyer._id.toString(),
        buyerName: buyer.name, rating: review.rating, comment: review.comment,
        createdAt: rnow, updatedAt: rnow,
      });
      console.log("Created review for:", orderNumber);
    }
  }
  return order;
}

async function main() {
  const config = readConfig();
  const { client, db } = await connectDatabase(config);
  try {
    await initializeDomainDatabase(db);
    const cropValidator = (await db.listCollections({ name: COLLECTIONS.crops }).next())?.options?.validator;
    const batchValidator = (await db.listCollections({ name: COLLECTIONS.batches }).next())?.options?.validator;
    const legacyCrops = !cropValidator?.$jsonSchema?.properties?.season;
    const legacyBatches = !batchValidator?.$and?.[0]?.$jsonSchema?.properties?.title;

    const admin = await ensureUser(db, {
      email: "admin@krishihaat.com", name: "KrishiHaat Admin", role: "admin", password: "Admin@1234",
    });
    const demoOperator = await ensureUser(db, {
      email: "demo-farm@krishihaat.example.com", name: "KrishiHaat Demo Farm Operator", role: "operator",
      password: "Farm@1234", operatorVerified: true, phone: "+8801711000001", district: "Bogura",
    });
    const secondOperator = await ensureUser(db, {
      email: "rangan-farm@krishihaat.example.com", name: "Rangan Cooperative", role: "operator",
      password: "Farm@1234", operatorVerified: true, phone: "+8801711000002", district: "Rajshahi",
    });
    await ensureUser(db, {
      email: "pending-farm@krishihaat.example.com", name: "Green Valley Applicant", role: "operator",
      password: "Farm@1234", operatorVerified: false, district: "Cumilla",
    });
    const buyer = await ensureUser(db, {
      email: "buyer@krishihaat.example.com", name: "Nusrat Jahan", role: "buyer",
      password: "Buyer@1234", phone: "+8801712345678", district: "Dhaka",
      address: "12 Lake Road, Dhanmondi, Dhaka 1205",
    });

    await ensureProfile(db, {
      userId: demoOperator._id, farmName: "KrishiHaat Demo Farm", district: "Bogura",
      address: "Bogura demonstration farm", description: "Verified cooperative supplying seasonal produce from Bogura.",
    });
    await ensureProfile(db, {
      userId: secondOperator._id, farmName: "Padma Green Cooperative", district: "Rajshahi",
      address: "Padma Bank Road, Rajshahi", description: "Farmer group growing Himsagar mango, lychee and aromatic rice near the Padma.",
    });
    if (!await db.collection(COLLECTIONS.operators).findOne({ userId: "pending-farm@krishihaat.example.com" })) {
      await db.collection(COLLECTIONS.operators).insertOne({
        _id: new ObjectId(), userId: "pending-farm@krishihaat.example.com", farmName: "Green Valley Collective",
        district: "Cumilla", status: "pending", address: "Cumilla Sadar", description: "New cooperative awaiting admin verification.",
        createdAt: new Date(), updatedAt: new Date(),
      });
    }

    const cropSpecs = [
      { slug: "demo-tomato", name: "Tomato", category: "Vegetable", season: "Winter", description: "Juicy farm-ripened tomatoes.", imageUrl: "/images/tomatoes-ripe.webp" },
      { slug: "demo-eggplant", name: "Eggplant", category: "Vegetable", season: "Year-round", description: "Tender purple brinjal grown in small plots.", imageUrl: "/images/eggplant.webp" },
      { slug: "demo-guava", name: "Guava", category: "Fruit", season: "Winter", description: "Sweet and aromatic seasonal guava.", imageUrl: "/images/guava.webp" },
      { slug: "demo-mango", name: "Mango", category: "Fruit", season: "Summer", description: "Orchard-ripened mangoes from Rajshahi.", imageUrl: "/images/mango.webp" },
      { slug: "demo-rice", name: "Rice", category: "Rice & Grain", season: "Aman", description: "Aromatic traditional Bangladeshi rice.", imageUrl: "/images/rice.webp" },
      { slug: "demo-lentils", name: "Lentils", category: "Rice & Grain", season: "Winter", description: "Protein-rich masoor lentils, carefully cleaned.", imageUrl: "/images/lentils.webp" },
      { slug: "himsagar-mango", name: "Himsagar Mango", category: "Fruit", season: "Summer", description: "Signature Rajshahi Himsagar mango, naturally ripened on the tree.", imageUrl: "/images/mango.webp" },
      { slug: "lychee", name: "Lychee", category: "Fruit", season: "Summer", description: "Fresh, sweet lychee clusters harvested to order.", imageUrl: "/images/fruits.webp" },
      { slug: "chinigura-rice", name: "Chinigura Rice", category: "Rice & Grain", season: "Aman", description: "Fragrant fine-grain Chinigura rice from Bogura.", imageUrl: "/images/grains.webp" },
      { slug: "sundarbans-honey", name: "Sundarbans Honey", category: "Honey & Dairy", season: "Winter", description: "Raw forest honey collected by local beekeepers.", imageUrl: "/images/vegetables.webp" },
    ];
    const crops = {};
    for (const spec of cropSpecs) crops[spec.slug] = await ensureCrop(db, spec, legacyCrops);

    const future = (days) => new Date(Date.now() + days * DAY);
    const past = (days) => new Date(Date.now() - days * DAY);
    const demoId = demoOperator._id.toString();
    const ranganId = secondOperator._id.toString();

    const batches = {};
    const batchSpecs = [
      { slug: "demo-tomato-harvest", crop: "demo-tomato", operatorId: demoId, district: "Bogura", expectedHarvestAt: future(3), totalQuantityGrams: 120000, availableQuantityGrams: 120000, priceMinorPerKg: 6500, status: "open", title: "Bogura Farm Tomatoes" },
      { slug: "demo-eggplant-harvest", crop: "demo-eggplant", operatorId: demoId, district: "Bogura", expectedHarvestAt: future(5), totalQuantityGrams: 85000, availableQuantityGrams: 85000, priceMinorPerKg: 5500, status: "open", title: "Purple Brinjal Harvest" },
      { slug: "demo-guava-harvest", crop: "demo-guava", operatorId: demoId, district: "Bogura", expectedHarvestAt: future(7), totalQuantityGrams: 75000, availableQuantityGrams: 75000, priceMinorPerKg: 8000, status: "open", title: "Sweet Winter Guava" },
      { slug: "demo-mango-harvest", crop: "demo-mango", operatorId: demoId, district: "Bogura", expectedHarvestAt: future(10), totalQuantityGrams: 95000, availableQuantityGrams: 95000, priceMinorPerKg: 11000, status: "open", title: "Orchard Mango Pre-order" },
      { slug: "demo-rice-harvest", crop: "demo-rice", operatorId: demoId, district: "Bogura", expectedHarvestAt: future(12), totalQuantityGrams: 250000, availableQuantityGrams: 250000, priceMinorPerKg: 7000, status: "open", title: "Aman Rice From Bogura" },
      { slug: "demo-lentils-harvest", crop: "demo-lentils", operatorId: demoId, district: "Bogura", expectedHarvestAt: future(14), totalQuantityGrams: 100000, availableQuantityGrams: 100000, priceMinorPerKg: 14000, status: "open", title: "Cleaned Masoor Lentils" },
      { slug: "rajshahi-himsagar-sold-out", crop: "himsagar-mango", operatorId: ranganId, district: "Rajshahi", expectedHarvestAt: future(8), totalQuantityGrams: 200000, availableQuantityGrams: 0, priceMinorPerKg: 12000, status: "open", title: "Rajshahi Himsagar Mango — First Pick", description: "2000 kg of naturally ripened Himsagar mangoes, fully reserved by early buyers." },
      { slug: "padma-lychee-open", crop: "lychee", operatorId: ranganId, district: "Rajshahi", expectedHarvestAt: future(9), totalQuantityGrams: 160000, availableQuantityGrams: 154000, priceMinorPerKg: 16000, status: "open", title: "Padma Bank Lychee Harvest", description: "Sweet lychee from riverside orchards, picked the morning it ships." },
      { slug: "chinigura-rice-open", crop: "chinigura-rice", operatorId: ranganId, district: "Rajshahi", expectedHarvestAt: future(16), totalQuantityGrams: 300000, availableQuantityGrams: 292000, priceMinorPerKg: 9500, status: "open", title: "Fragrant Chinigura Rice", description: "Aromatic Chinigura paddy milled fresh after harvest." },
      { slug: "sundarbans-honey-open", crop: "sundarbans-honey", operatorId: ranganId, district: "Khulna", expectedHarvestAt: future(20), totalQuantityGrams: 60000, availableQuantityGrams: 58000, priceMinorPerKg: 45000, status: "open", title: "Raw Sundarbans Forest Honey", description: "Unfiltered honey collected by cooperative beekeepers." },
      { slug: "winter-tomato-dispatched", crop: "demo-tomato", operatorId: demoId, district: "Bogura", expectedHarvestAt: past(1), totalQuantityGrams: 90000, availableQuantityGrams: 84000, priceMinorPerKg: 6000, status: "dispatched", title: "Winter Tomato Dispatch" },
      { slug: "guava-delivered", crop: "demo-guava", operatorId: ranganId, district: "Rajshahi", expectedHarvestAt: past(4), totalQuantityGrams: 70000, availableQuantityGrams: 64000, priceMinorPerKg: 7500, status: "delivered", title: "Rajshahi Guava — Delivered Batch" },
    ];
    for (const spec of batchSpecs) {
      const { crop, ...rest } = spec;
      const cropDoc = crops[crop];
      batches[spec.slug] = await ensureBatch(db, { ...rest, cropId: cropDoc._id, imageUrl: cropDoc.imageUrl }, legacyBatches);
    }

    await ensurePaidOrder(db, {
      orderNumber: "KH-SEED-1001", buyer, batch: batches["rajshahi-himsagar-sold-out"], crop: crops["himsagar-mango"],
      quantityGrams: 120000, status: "confirmed",
      review: { rating: 5, comment: "The mangoes were beautiful and the farm kept every update transparent." },
    });
    await ensurePaidOrder(db, {
      orderNumber: "KH-SEED-1002", buyer, batch: batches["rajshahi-himsagar-sold-out"], crop: crops["himsagar-mango"],
      quantityGrams: 80000, status: "confirmed",
    });
    await ensurePaidOrder(db, {
      orderNumber: "KH-SEED-1003", buyer, batch: batches["padma-lychee-open"], crop: crops["lychee"],
      quantityGrams: 6000, status: "confirmed",
    });
    await ensurePaidOrder(db, {
      orderNumber: "KH-SEED-1004", buyer, batch: batches["chinigura-rice-open"], crop: crops["chinigura-rice"],
      quantityGrams: 8000, status: "confirmed",
    });
    await ensurePaidOrder(db, {
      orderNumber: "KH-SEED-1005", buyer, batch: batches["winter-tomato-dispatched"], crop: crops["demo-tomato"],
      quantityGrams: 6000, status: "out_for_delivery",
    });
    await ensurePaidOrder(db, {
      orderNumber: "KH-SEED-1006", buyer, batch: batches["guava-delivered"], crop: crops["demo-guava"],
      quantityGrams: 6000, status: "completed",
      review: { rating: 5, comment: "Fresh, sweet guava delivered right after harvest. Would order again!" },
    });

    // Backfill operatorId on any reviews created before farm-level ratings existed.
    const reviews = db.collection(COLLECTIONS.reviews);
    const legacyReviews = await reviews.find({ operatorId: { $exists: false } }).toArray();
    for (const old of legacyReviews) {
      const order = await db.collection(COLLECTIONS.orders).findOne({ _id: old.orderId });
      if (order?.operatorId) await reviews.updateOne({ _id: old._id }, { $set: { operatorId: order.operatorId } });
    }

    const counts = {};
    for (const name of Object.values(COLLECTIONS)) counts[name] = await db.collection(name).countDocuments();
    console.log("Seed complete. Collection counts:", JSON.stringify(counts));
    console.log("Admin: admin@krishihaat.com / Admin@1234 | Operator: rangan-farm@krishihaat.example.com / Farm@1234 | Buyer: buyer@krishihaat.example.com / Buyer@1234");
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error("Seed failed:", error);
  process.exitCode = 1;
});
