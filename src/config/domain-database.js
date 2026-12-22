import { isDeepStrictEqual } from "node:util";
import { domainModels } from "./domain-models.js";

async function ensureCollection(db, model, allowLegacyValidators) {
  const collectionInfo = () => db.listCollections({ name: model.name }).next();
  let info = await collectionInfo();

  if (!info) {
    try {
      await db.createCollection(model.name, {
        validator: model.validator,
        validationLevel: "strict",
        validationAction: "error",
      });
    } catch (error) {
      // Another service instance may have initialized the collection first.
      if (error.code !== 48) throw error;
    }
    info = await collectionInfo();
  }

  // Existing validators are never silently replaced. Schema changes require
  // an explicit migration using a database account with migration privileges.
  const outdated = !isDeepStrictEqual(info.options?.validator, model.validator) ||
    (info.options?.validationLevel ?? "strict") !== "strict" ||
    (info.options?.validationAction ?? "error") !== "error";
  if (outdated) {
    if (!allowLegacyValidators) {
      throw new Error("Database schema migration required for " + model.name);
    }
    console.warn("Using legacy validator for " + model.name + "; application-level validation remains active.");
  }

  await db.collection(model.name).createIndexes(model.indexes);
}

export async function initializeDomainDatabase(db, { allowLegacyValidators = process.env.MONGODB_ALLOW_LEGACY_VALIDATORS === "true" } = {}) {
  await Promise.all(domainModels.map((model) => ensureCollection(db, model, allowLegacyValidators)));
}
