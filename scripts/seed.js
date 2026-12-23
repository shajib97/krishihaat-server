// Resets KrishiHaat's data to a complete demo: run with `npm run seed`.
// It drops and rebuilds crops, batches, orders and payments, and creates or
// updates the demo accounts in BetterAuth's users collection.
import "dotenv/config";
import mongoose from "mongoose";
import { hashPassword } from "better-auth/crypto";
import { ObjectId } from "mongodb";
import { connectDatabase, domainModels } from "../src/config/database.js";
import { readConfig } from "../src/config/env.js";
import { Crop } from "../src/modules/crop/crop.model.js";
import { Batch } from "../src/modules/batch/batch.model.js";
import { Order } from "../src/modules/order/order.model.js";
import { Payment } from "../src/modules/payment/payment.model.js";
import { orderTotal } from "../src/modules/order/order.service.js";

const DAY = 86400000;
const future = (days) => new Date(Date.now() + days * DAY);
const past = (days) => new Date(Date.now() - days * DAY);

// Collections from the earlier data design are removed so exactly 5 remain.
const legacyCollections = ["harvest_batches", "operator_profiles", "payment_checkouts", "refunds", "reviews"];

async function ensureUser(db, { email, name, role, password, isVerified = false, phone, district, address, farmName = null }) {
  const users = db.collection("user");
  const now = new Date();
  let user = await users.findOne({ email });
  if (!user) {
    const _id = new ObjectId();
    user = { _id, name, email, emailVerified: true, image: null, createdAt: now, updatedAt: now };
    await users.insertOne(user);
    await db.collection("account").insertOne({
      _id: new ObjectId(), accountId: _id.toString(), providerId: "credential", userId: _id,
      password: await hashPassword(password), createdAt: now, updatedAt: now,
    });
    console.log("Created user:", email);
  }
  await users.updateOne({ _id: user._id }, {
    $set: { name, role, isVerified, phone, district, address, farmName, emailVerified: true, updatedAt: now },
    $unset: { operatorVerified: "", requestedRole: "", accountType: "" },
  });
  return { ...user, name, email, role, isVerified, farmName, district, phone, address };
}

async function main() {
  const config = readConfig();
  // Old collections may not fit the new indexes, so they are built after the drop below.
  const database = await connectDatabase(config, { buildIndexes: false });
  const { db } = database;
  try {
    // 1. Old data design out, the 5 collections rebuilt.
    const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
    for (const name of [...legacyCollections, "crops", "batches", "orders", "payments"]) {
      if (existing.has(name)) await db.dropCollection(name);
    }
    for (const model of domainModels) await model.createCollection().then(() => model.createIndexes());

    // 2. Every existing account moves to the new role names and isVerified flag.
    const users = db.collection("user");
    await users.updateMany({ role: "buyer" }, { $set: { role: "user" } });
    await users.updateMany({ role: { $nin: ["user", "operator", "admin"] } }, { $set: { role: "user" } });
    await users.updateMany({ operatorVerified: { $exists: true } }, [{ $set: { isVerified: { $eq: ["$operatorVerified", true] } } }]);
    await users.updateMany({ isVerified: { $exists: false } }, { $set: { isVerified: false } });
    await users.updateMany({}, { $unset: { operatorVerified: "", requestedRole: "" } });
    // BetterAuth's MongoDB adapter links accounts by ObjectId; older seeds wrote a string.
    const accounts = db.collection("account");
    for (const account of await accounts.find({ userId: { $type: "string" } }).toArray()) {
      if (ObjectId.isValid(account.userId)) await accounts.updateOne({ _id: account._id }, { $set: { userId: new ObjectId(account.userId) } });
    }

    // 3. Demo accounts.
    await ensureUser(db, { email: "admin@krishihaat.com", name: "KrishiHaat Admin", role: "admin", password: "Admin@1234", phone: "+8801700000000", district: "Dhaka" });
    const padma = await ensureUser(db, {
      email: "rangan-farm@krishihaat.example.com", name: "Rangan Ali", role: "operator", password: "Farm@1234", isVerified: true,
      phone: "+8801711000002", district: "Rajshahi", address: "Padma Bank Road, Rajshahi", farmName: "Padma Green Cooperative",
    });
    const barind = await ensureUser(db, {
      email: "demo-farm@krishihaat.example.com", name: "Sabina Khatun", role: "operator", password: "Farm@1234", isVerified: true,
      phone: "+8801711000001", district: "Bogura", address: "Sherpur Road, Bogura", farmName: "Barind Sabuj Krishak Group",
    });
    await ensureUser(db, {
      email: "pending-farm@krishihaat.example.com", name: "Kamal Hossain", role: "operator", password: "Farm@1234", isVerified: false,
      phone: "+8801711000003", district: "Cumilla", address: "Cumilla Sadar", farmName: "Green Valley Collective",
    });
    const buyer = await ensureUser(db, {
      email: "buyer@krishihaat.example.com", name: "Nusrat Jahan", role: "user", password: "Buyer@1234",
      phone: "+8801712345678", district: "Dhaka", address: "12 Lake Road, Dhanmondi, Dhaka 1205",
    });
    const buyer2 = await ensureUser(db, {
      email: "buyer2@krishihaat.example.com", name: "Tanvir Ahmed", role: "user", password: "Buyer@1234",
      phone: "+8801812345679", district: "Chattogram", address: "House 7, Road 3, Khulshi, Chattogram",
    });

    // 4. Crops (master data). One is inactive to show that state.
    const cropSpecs = [
      ["Himsagar Mango", "Fruit", "/images/mango.webp", "May to July", "Rajshahi's famous fibre-free mango, ripened on the tree."],
      ["Lychee", "Fruit", "/images/fruits.webp", "May to June", "Juicy Bombai lychee from riverside orchards."],
      ["Guava", "Fruit", "/images/guava.webp", "August to November", "Crunchy, sweet Kazi guava."],
      ["Tomato", "Vegetable", "/images/tomatoes-ripe.webp", "November to March", "Winter tomatoes picked red-ripe."],
      ["Brinjal", "Vegetable", "/images/eggplant.webp", "Year-round", "Tender purple brinjal from small family plots."],
      ["Chinigura Rice", "Rice & Grain", "/images/rice.webp", "November to December", "Fragrant small-grain aromatic rice from the Barind tract."],
      ["Masoor Dal", "Rice & Grain", "/images/lentils.webp", "February to March", "Cleaned red lentils, protein-rich and quick to cook."],
      ["Sundarbans Honey", "Honey & Dairy", "/images/grains.webp", "April to June", "Raw khalisha flower honey collected by licensed mouals."],
      ["Padma Hilsa", "Fish", "/images/vegetables.webp", "July to October", "River hilsa from the Padma, iced at the landing ghat."],
      ["Turmeric", "Spice", "/images/vegetables.webp", "January to March", "Sun-dried turmeric fingers from hill farms."],
    ];
    const crops = {};
    for (const [name, category, image, season, description] of cropSpecs) {
      crops[name] = await Crop.create({ name, category, image, season, description, isActive: name !== "Turmeric" });
    }

    // 5. Batches: open, sold out, dispatched, delivered and cancelled.
    const batch = (operator, cropName, spec) => Batch.create({
      cropId: crops[cropName]._id, cropName, category: crops[cropName].category, image: crops[cropName].image,
      operatorName: operator.name, operatorEmail: operator.email, farmName: operator.farmName,
      availableKg: spec.totalKg, minOrderKg: 5, deliveryCharge: 120, status: "open", ...spec,
    });
    const b = {
      mango: await batch(padma, "Himsagar Mango", { title: "Rajshahi Himsagar Mango, early harvest", district: "Rajshahi", harvestDate: future(18), totalKg: 2000, pricePerKg: 120, minOrderKg: 10, description: "Tree-ripened Himsagar from our Bagha orchards, hand-picked and packed in ventilated 10 kg crates." }),
      mangoSoldOut: await batch(padma, "Himsagar Mango", { title: "Himsagar Mango, first pick (sold out)", district: "Rajshahi", harvestDate: future(10), totalKg: 300, pricePerKg: 130, minOrderKg: 10, description: "The first and sweetest pick of the season. Fully pre-ordered by early buyers." }),
      lychee: await batch(padma, "Lychee", { title: "Padma bank Bombai lychee", district: "Rajshahi", harvestDate: future(12), totalKg: 800, pricePerKg: 160, description: "Lychee picked at dawn and shipped the same day in leaf-lined baskets." }),
      honey: await batch(padma, "Sundarbans Honey", { title: "Raw Sundarbans khalisha honey", district: "Khulna", harvestDate: future(25), totalKg: 150, pricePerKg: 950, minOrderKg: 1, deliveryCharge: 80, description: "Unprocessed forest honey from licensed mouals, bottled in 1 kg food-grade jars." }),
      rice: await batch(barind, "Chinigura Rice", { title: "Barind Chinigura aromatic rice", district: "Bogura", harvestDate: future(30), totalKg: 3000, pricePerKg: 135, minOrderKg: 10, description: "Aromatic Chinigura milled fresh after harvest and packed in 10 kg cotton bags." }),
      tomato: await batch(barind, "Tomato", { title: "Bogura winter tomatoes", district: "Bogura", harvestDate: future(6), totalKg: 1200, pricePerKg: 60, description: "Red-ripe winter tomatoes grown without growth hormones, packed in 5 kg crates." }),
      brinjal: await batch(barind, "Brinjal", { title: "Purple brinjal from family plots", district: "Bogura", harvestDate: future(8), totalKg: 600, pricePerKg: 55, description: "Tender, seedless purple brinjal harvested the morning of dispatch." }),
      dal: await batch(barind, "Masoor Dal", { title: "Cleaned masoor dal, new crop", district: "Naogaon", harvestDate: future(40), totalKg: 1000, pricePerKg: 140, minOrderKg: 5, description: "New-season red lentils, machine-cleaned and stone-free." }),
      hilsa: await batch(padma, "Padma Hilsa", { title: "Padma hilsa, monsoon catch", district: "Rajshahi", harvestDate: future(45), totalKg: 400, pricePerKg: 1400, minOrderKg: 2, deliveryCharge: 200, description: "River hilsa (1 to 1.3 kg each) iced at the ghat and delivered in insulated boxes." }),
      guavaDispatched: await batch(barind, "Guava", { title: "Kazi guava, dispatched batch", status: "dispatched", district: "Bogura", harvestDate: past(2), totalKg: 500, pricePerKg: 80, description: "Crunchy Kazi guava, already harvested and on its way to buyers." }),
      tomatoDelivered: await batch(barind, "Tomato", { title: "Early winter tomatoes, delivered", status: "delivered", district: "Bogura", harvestDate: past(12), totalKg: 400, pricePerKg: 65, description: "Our first tomato batch of the season, delivered to buyers in Dhaka." }),
      lycheeCancelled: await batch(padma, "Lychee", { title: "Lychee, storm-hit batch (cancelled)", district: "Dinajpur", harvestDate: future(5), totalKg: 500, pricePerKg: 150, description: "This harvest was lost to a hailstorm, so the batch was cancelled and paid orders are being refunded." }),
    };

    // 6. Orders and their payment records. availableKg goes down only for paid orders.
    let orderCount = 0;
    async function order(batchDoc, who, quantityKg, { status = "confirmed", paymentStatus = "paid", paymentRecords = ["VALID"], review, card = "BKASH-BKash" } = {}) {
      const tranId = "KH" + new mongoose.Types.ObjectId().toHexString();
      const doc = await Order.create({
        batchId: batchDoc._id, batchTitle: batchDoc.title, cropName: batchDoc.cropName, image: batchDoc.image, harvestDate: batchDoc.harvestDate,
        operatorEmail: batchDoc.operatorEmail, farmName: batchDoc.farmName,
        buyerName: who.name, buyerEmail: who.email, buyerPhone: who.phone ?? "+8801712345678",
        deliveryAddress: who.address ?? "12 Lake Road, Dhanmondi, Dhaka 1205", deliveryDistrict: who.district ?? "Dhaka",
        quantityKg, pricePerKg: batchDoc.pricePerKg, deliveryCharge: batchDoc.deliveryCharge,
        totalAmount: orderTotal(quantityKg, batchDoc.pricePerKg, batchDoc.deliveryCharge),
        status, paymentStatus, tranId, ...(review ? { review: { rating: review[0], comment: review[1], createdAt: past(1) } } : {}),
      });
      for (const record of paymentRecords) {
        await Payment.create({
          orderId: doc._id, batchId: batchDoc._id, tranId, amount: doc.totalAmount, currency: "BDT", status: record,
          ...(record === "VALID" ? { valId: "SEED" + (++orderCount) + Date.now().toString(36), cardType: card } : {}),
          buyerEmail: who.email, operatorEmail: batchDoc.operatorEmail, cropName: batchDoc.cropName,
        });
      }
      if (paymentStatus !== "unpaid") await Batch.updateOne({ _id: batchDoc._id }, { $inc: { availableKg: -quantityKg } });
      return doc;
    }

    await order(b.mango, buyer, 20);
    await order(b.mango, buyer2, 50, { card: "VISA-Dutch Bangla" });
    await order(b.mangoSoldOut, buyer, 120);
    await order(b.mangoSoldOut, buyer2, 180, { card: "NAGAD-Nagad" });
    await order(b.lychee, buyer, 15);
    await order(b.rice, buyer2, 30, { card: "MASTER-City Bank" });
    await order(b.honey, buyer, 3);
    await order(b.guavaDispatched, buyer, 10, { status: "dispatched" });
    await order(b.guavaDispatched, buyer2, 25, { status: "dispatched" });
    await order(b.tomatoDelivered, buyer, 10, { status: "delivered", review: [5, "Bright red, firm and full of flavour. Arrived the day after harvest!"] });
    await order(b.tomatoDelivered, buyer2, 20, { status: "delivered", review: [4, "Very fresh tomatoes, one crate had a few soft ones."] });
    // Cancelled batch: its paid order is refund pending.
    await order(b.lycheeCancelled, buyer, 10, { status: "cancelled", paymentStatus: "refund_pending" });
    await Batch.updateOne({ _id: b.lycheeCancelled._id }, { $set: { status: "cancelled" } });
    // A failed and a cancelled payment attempt, plus an unpaid pending order.
    await order(b.tomato, buyer, 10, { status: "failed", paymentStatus: "unpaid", paymentRecords: ["FAILED"] });
    await order(b.brinjal, buyer2, 5, { status: "failed", paymentStatus: "unpaid", paymentRecords: ["CANCELLED"] });
    await order(b.dal, buyer, 5, { status: "pending", paymentStatus: "unpaid", paymentRecords: [] });

    const counts = {};
    for (const name of ["user", "crops", "batches", "orders", "payments"]) counts[name] = await db.collection(name).countDocuments();
    console.log("Seed complete:", JSON.stringify(counts));
    console.log("Admin admin@krishihaat.com / Admin@1234 | Operator rangan-farm@krishihaat.example.com / Farm@1234 | User buyer@krishihaat.example.com / Buyer@1234");
  } finally {
    await database.close();
  }
}

main().catch((error) => {
  console.error("Seed failed:", error);
  process.exitCode = 1;
});
