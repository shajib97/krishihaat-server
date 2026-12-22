import "dotenv/config";
import { MongoClient } from "mongodb";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { COLLECTIONS, domainModels } from "./domain-models.js";
import { readConfig } from "./env.js";

export function previousCatalogValidator(model) {
  const previous = structuredClone(model.validator);
  if (model.name === COLLECTIONS.crops) {
    delete previous.$jsonSchema.properties.season;
    previous.$jsonSchema.properties.category.enum = ["Vegetables", "Fruits", "Grains & pulses"];
  } else if (model.name === COLLECTIONS.batches) {
    delete previous.$and[0].$jsonSchema.properties.title;
    delete previous.$and[0].$jsonSchema.properties.imageUrl;
  }
  return previous;
}

async function migrate() {
  const config = readConfig();
  const client = new MongoClient(process.env.MONGODB_MIGRATION_URI || config.mongoUri, { serverSelectionTimeoutMS: 10000 });
  try {
    await client.connect();
    const db = client.db(config.databaseName);
    const models = domainModels.filter(model => [COLLECTIONS.crops, COLLECTIONS.batches].includes(model.name));
    const pending = [];
    for (const model of models) {
      const info = await db.listCollections({ name: model.name }).next();
      if (!info || (info.options?.validationLevel ?? "strict") !== "strict" ||
          (info.options?.validationAction ?? "error") !== "error") {
        throw new Error("Unexpected collection state: " + model.name);
      }
      const validator = info.options?.validator;
      if (isDeepStrictEqual(validator, model.validator)) continue;
      if (!isDeepStrictEqual(validator, previousCatalogValidator(model))) throw new Error("Unexpected validator: " + model.name);
      pending.push(model);
    }
    for (const model of pending) {
      await db.command({ collMod: model.name, validator: model.validator, validationLevel: "strict", validationAction: "error" });
      const info = await db.listCollections({ name: model.name }).next();
      if (!isDeepStrictEqual(info?.options?.validator, model.validator)) throw new Error("Migration verification failed: " + model.name);
      console.log("Migrated " + model.name);
    }
    console.log("Catalog details schema verified.");
  } finally {
    await client.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  migrate().catch(error => { console.error("Migration failed:", error.codeName || error.message); process.exitCode = 1; });
}
