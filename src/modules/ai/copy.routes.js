import { Router } from "express";
import { ObjectId } from "mongodb";
import { COLLECTIONS } from "../../config/domain-models.js";
import { normalizeCropCategory } from "../../config/crop-categories.js";
import { AssistantError } from "./gemini.js";

const WINDOW_MS = 60_000;

function createRateLimiter() {
  let startedAt = Date.now();
  let requests = 0;
  let inFlight = 0;
  const users = new Map();
  return {
    acquire(userId) {
      const now = Date.now();
      if (now - startedAt >= WINDOW_MS) {
        startedAt = now;
        requests = 0;
        users.clear();
      }
      const userCount = users.get(userId) ?? 0;
      if (inFlight >= 2 || requests >= 10 || userCount >= 4) return false;
      requests++;
      inFlight++;
      users.set(userId, userCount + 1);
      return true;
    },
    release() { inFlight--; },
  };
}

export function createOperatorCopyRouter({ db, generate }) {
  const router = Router();
  const limiter = createRateLimiter();
  const crops = db.collection(COLLECTIONS.crops);
  const farms = db.collection(COLLECTIONS.operators);

  router.post("/", async (req, res, next) => {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        typeof body.cropId !== "string" || !/^[a-f0-9]{24}$/i.test(body.cropId)) {
      return res.status(400).json({ success: false, message: "Select an active crop first." });
    }
    if (!generate) {
      return res.status(503).json({ success: false, message: "The AI copywriter is not configured yet. Please try again later." });
    }
    if (!limiter.acquire(req.auth.user.id)) {
      res.set("Retry-After", "60");
      return res.status(429).json({ success: false, message: "Too many AI requests. Please wait a minute and try again." });
    }
    try {
      const crop = await crops.findOne({ _id: new ObjectId(body.cropId), status: "active" },
        { projection: { name: 1, category: 1, season: 1, description: 1 } });
      if (!crop) return res.status(400).json({ success: false, message: "Select an active crop first." });
      const farm = await farms.findOne({ userId: req.auth.user.id, status: "verified" },
        { projection: { farmName: 1, district: 1, _id: 0 } });
      if (!farm) return res.status(403).json({ success: false, message: "A verified farm is required." });

      const language = body.language === "bn" ? "bn" : "en";
      const district = typeof body.district === "string" && body.district.trim() ? body.district.trim().slice(0, 80) : farm.district;
      const quantityKg = Number.isInteger(body.totalQuantityGrams) && body.totalQuantityGrams >= 1000
        ? Math.round(body.totalQuantityGrams / 1000) : null;
      const priceBdt = Number.isInteger(body.priceMinorPerKg) && body.priceMinorPerKg >= 100
        ? body.priceMinorPerKg / 100 : null;
      const harvestDate = typeof body.expectedHarvestAt === "string" && !Number.isNaN(Date.parse(body.expectedHarvestAt))
        ? new Date(body.expectedHarvestAt).toISOString().slice(0, 10) : null;

      const result = await generate({
        language,
        farm,
        crop: { name: crop.name, category: normalizeCropCategory(crop.category), season: crop.season ?? null, description: crop.description },
        batch: { district, quantityKg, priceBdtPerKg: priceBdt, harvestDate },
      });
      return res.json({ success: true, ...result });
    } catch (error) {
      if (error instanceof AssistantError) return res.status(error.status).json({ success: false, message: error.message });
      return next(error);
    } finally {
      limiter.release();
    }
  });

  return router;
}
