import { Router } from "express";
import { COLLECTIONS } from "../../config/domain-models.js";
import { normalizeCropCategory } from "../../config/crop-categories.js";
import { publishedHarvests } from "../marketplace/published-harvests.js";
import { AssistantError, createGeminiGenerator } from "./gemini.js";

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
      if (inFlight >= 3 || requests >= 12 || userCount >= 3) return false;
      requests++;
      inFlight++;
      users.set(userId, userCount + 1);
      return true;
    },
    release() { inFlight--; },
  };
}

function relevantWords(question) {
  const words = question.toLowerCase().match(/[\p{L}\p{M}\p{N}]{3,30}/gu) ?? [];
  return [...new Set(words)].slice(0, 20);
}

export async function assistantListings(db, question) {
  const words = relevantWords(question);
  const pipeline = [...publishedHarvests()];
  if (words.length) {
    // Tokens contain only Unicode letters, marks, and numbers. They are literal
    // terms used to prioritize public listings without accepting query operators.
    const pattern = words.join("|");
    pipeline.push({ $set: {
      relevance: { $cond: [{ $regexMatch: {
        input: { $concat: ["$crop.name", " ", "$crop.category", " ", "$district", " ", "$farm.farmName"] },
        regex: pattern, options: "i",
      } }, 1, 0] },
    } });
  }
  pipeline.push(
    { $sort: { ...(words.length ? { relevance: -1 } : {}), expectedHarvestAt: 1, _id: 1 } },
    { $limit: 30 },
    { $project: { _id: 0, slug: 1, cropName: "$crop.name", category: "$crop.category",
      district: 1, farmName: "$farm.farmName", expectedHarvestAt: 1, availableQuantityGrams: 1, priceMinorPerKg: 1 } },
  );
  const rows = await db.collection(COLLECTIONS.batches).aggregate(pipeline, { maxTimeMS: 5000 }).toArray();
  return rows.map(row => ({ ...row, category: normalizeCropCategory(row.category), expectedHarvestAt: row.expectedHarvestAt.toISOString() }));
}

export function createAssistantRouter({ db, config, generate = createGeminiGenerator(config) }) {
  const router = Router();
  const limiter = createRateLimiter();
  router.get("/", (_req, res) => res.json({ success: true, available: Boolean(generate) }));
  router.post("/", async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).length !== 1 || typeof body.question !== "string" ||
        !body.question.trim() || body.question.length > 600) {
      return res.status(400).json({ success: false, message: "Enter a question between 1 and 600 characters." });
    }
    if (!generate) return res.status(503).json({ success: false, message: "The harvest assistant is not configured yet. Please try again later." });
    if (!limiter.acquire(req.auth.user.id)) {
      res.set("Retry-After", "60");
      return res.status(429).json({ success: false, message: "Too many assistant requests. Please wait a minute and try again." });
    }
    try {
      const question = body.question.trim();
      const listings = await assistantListings(db, question);
      const result = await generate({ role: req.auth.user.role, question, listings });
      const bySlug = new Map(listings.map(listing => [listing.slug, listing]));
      const recommendations = [...new Set(result.recommendedSlugs)]
        .filter(slug => bySlug.has(slug)).slice(0, 5).map(slug => bySlug.get(slug));
      return res.json({ success: true, answer: result.answer, recommendations });
    } catch (error) {
      if (error instanceof AssistantError) return res.status(error.status).json({ success: false, message: error.message });
      throw error;
    } finally {
      limiter.release();
    }
  });
  return router;
}
