import { Batch } from "../batch/batch.model.js";
import { Crop } from "../crop/crop.model.js";
import { toBatch } from "../batch/batch.service.js";
import { AppError, badRequest } from "../../utils/AppError.js";
import { objectId } from "../../utils/validate.js";

const WINDOW_MS = 60_000;

// Keeps the Gemini free tier safe: a few requests per user per minute.
export function createRateLimiter({ perUser = 4, total = 15 } = {}) {
  let startedAt = Date.now();
  let requests = 0;
  const users = new Map();
  return (userKey) => {
    const now = Date.now();
    if (now - startedAt >= WINDOW_MS) {
      startedAt = now;
      requests = 0;
      users.clear();
    }
    const count = users.get(userKey) ?? 0;
    if (requests >= total || count >= perUser) return false;
    requests++;
    users.set(userKey, count + 1);
    return true;
  };
}

function words(question) {
  return [...new Set(question.toLowerCase().match(/[\p{L}\p{M}\p{N}]{3,30}/gu) ?? [])].slice(0, 20);
}

// Real data from our database goes with the prompt: open batches, most relevant first.
export async function assistantListings(question) {
  const terms = words(question);
  const pipeline = [{ $match: { status: "open", availableKg: { $gt: 0 } } }];
  if (terms.length) {
    pipeline.push({ $set: { relevance: { $cond: [{ $regexMatch: {
      input: { $concat: ["$title", " ", "$cropName", " ", "$category", " ", "$district", " ", "$farmName"] },
      regex: terms.join("|"), options: "i",
    } }, 1, 0] } } });
  }
  pipeline.push({ $sort: { ...(terms.length ? { relevance: -1 } : {}), harvestDate: 1 } }, { $limit: 30 });
  const batches = await Batch.aggregate(pipeline).option({ maxTimeMS: 5000 });
  return batches.map((batch) => ({
    id: batch._id.toString(), title: batch.title, cropName: batch.cropName, category: batch.category, district: batch.district,
    farmName: batch.farmName, harvestDate: batch.harvestDate.toISOString().slice(0, 10),
    availableKg: batch.availableKg, pricePerKg: batch.pricePerKg, minOrderKg: batch.minOrderKg,
  }));
}

export async function askAssistant({ generate, role, question }) {
  if (typeof question !== "string" || !question.trim() || question.length > 600) {
    throw badRequest("Enter a question between 1 and 600 characters.");
  }
  if (!generate) throw new AppError(503, "The harvest assistant is not configured yet. Please try again later.");
  const listings = await assistantListings(question.trim());
  const result = await generate({ role, question: question.trim(), listings });
  const ids = [...new Set(result.recommendedIds)].filter((id) => listings.some((listing) => listing.id === id)).slice(0, 5);
  const batches = ids.length ? await Batch.find({ _id: { $in: ids } }).lean() : [];
  const byId = new Map(batches.map((batch) => [batch._id.toString(), toBatch(batch)]));
  return { answer: result.answer, recommendations: ids.map((id) => byId.get(id)).filter(Boolean) };
}

// AI batch description writer for the Add Batch page.
export async function writeBatchDescription({ generate, operator, body }) {
  if (!generate) throw new AppError(503, "The AI writer is not configured yet. Please try again later.");
  const crop = await Crop.findOne({ _id: objectId(body?.cropId, "crop"), isActive: true }).lean();
  if (!crop) throw badRequest("Select an active crop first.");
  const totalKg = Number.isInteger(body.totalKg) && body.totalKg > 0 ? body.totalKg : null;
  const pricePerKg = typeof body.pricePerKg === "number" && body.pricePerKg > 0 ? body.pricePerKg : null;
  const harvestDate = typeof body.harvestDate === "string" && !Number.isNaN(Date.parse(body.harvestDate))
    ? new Date(body.harvestDate).toISOString().slice(0, 10) : null;
  const keywords = typeof body.keywords === "string" ? body.keywords.trim().slice(0, 200) : "";
  return generate({
    language: body.language === "bn" ? "bn" : "en",
    farm: { farmName: operator.farmName, district: operator.district },
    crop: { name: crop.name, category: crop.category, season: crop.season || null, description: crop.description },
    batch: {
      district: typeof body.district === "string" ? body.district.slice(0, 80) : operator.district,
      quantityKg: totalKg, priceBdtPerKg: pricePerKg, harvestDate, keywords,
    },
  });
}
