import mongoose from "mongoose";
import { MongoClient } from "mongodb";
import { Crop } from "../modules/crop/crop.model.js";
import { Batch } from "../modules/batch/batch.model.js";
import { Order } from "../modules/order/order.model.js";
import { Payment } from "../modules/payment/payment.model.js";

export const domainModels = [Crop, Batch, Order, Payment];

// Mongoose serves our models (crops, batches, orders, payments and the users
// collection). BetterAuth's MongoDB adapter uses the native driver connection.
export async function connectDatabase(config, { buildIndexes = true } = {}) {
  const client = new MongoClient(config.mongoUri, { serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000 });
  try {
    await client.connect();
    const db = client.db(config.databaseName);
    await db.command({ ping: 1 });
    await db.collection("user").createIndex({ email: 1 }, { unique: true, name: "user_email_uidx" });
    await db.collection("session").createIndex({ token: 1 }, { unique: true, name: "session_token_uidx" });

    // Indexes are built here on purpose (autoIndex off), so a failure stops startup with a clear error.
    await mongoose.connect(config.mongoUri, { dbName: config.databaseName, serverSelectionTimeoutMS: 10000, autoIndex: false });
    if (buildIndexes) await Promise.all(domainModels.map((model) => model.createIndexes()));

    return {
      client,
      db,
      async close() {
        await mongoose.disconnect();
        await client.close();
      },
    };
  } catch (error) {
    await mongoose.disconnect().catch(() => {});
    await client.close();
    throw error;
  }
}
