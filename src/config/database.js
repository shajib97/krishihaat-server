import { MongoClient } from "mongodb";

export async function connectDatabase(config) {
  const client = new MongoClient(config.mongoUri, {
    serverSelectionTimeoutMS: 10000,
    connectTimeoutMS: 10000,
  });
  try {
    await client.connect();
    const db = client.db(config.databaseName);
    await db.command({ ping: 1 });

    // Enforce account and session uniqueness before handling any requests.
    await db.collection("user").createIndex({ email: 1 }, { unique: true, name: "user_email_uidx" });
    await db.collection("session").createIndex({ token: 1 }, { unique: true, name: "session_token_uidx" });
    return { client, db };
  } catch (error) {
    await client.close();
    throw error;
  }
}
