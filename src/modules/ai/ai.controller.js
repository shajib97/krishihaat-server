import * as aiService from "./ai.service.js";
import { AssistantError } from "./gemini.js";

const assistantLimit = aiService.createRateLimiter({ perUser: 4, total: 15 });
const writerLimit = aiService.createRateLimiter({ perUser: 4, total: 10 });

function tooMany(res) {
  res.set("Retry-After", "60");
  return res.status(429).json({ success: false, message: "Too many AI requests. Please wait a minute and try again." });
}

function aiError(res, error) {
  if (error instanceof AssistantError) return res.status(error.status).json({ success: false, message: error.message });
  throw error;
}

export function getStatus(req, res) {
  res.json({ success: true, available: Boolean(req.app.locals.ai?.assistant) });
}

export async function ask(req, res) {
  if (!assistantLimit(req.user.email)) return tooMany(res);
  try {
    const result = await aiService.askAssistant({ generate: req.app.locals.ai?.assistant, role: req.user.role, question: req.body?.question });
    return res.json({ success: true, ...result });
  } catch (error) {
    return aiError(res, error);
  }
}

export async function writeDescription(req, res) {
  if (!writerLimit(req.user.email)) return tooMany(res);
  try {
    const copy = await aiService.writeBatchDescription({ generate: req.app.locals.ai?.writer, operator: req.user, body: req.body ?? {} });
    return res.json({ success: true, ...copy });
  } catch (error) {
    return aiError(res, error);
  }
}
