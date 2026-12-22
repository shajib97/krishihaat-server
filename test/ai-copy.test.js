import test from "node:test";
import assert from "node:assert/strict";
import { AssistantError, createHarvestCopyGenerator } from "../src/modules/ai/gemini.js";

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test("AI copywriter is optional and keeps the Gemini key server-side", () => {
  assert.equal(createHarvestCopyGenerator(null), null);
  const generate = createHarvestCopyGenerator({ apiKey: "server-only", model: "gemini-2.5-flash" }, async (url, options) => {
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/interactions");
    assert.equal(options.headers["x-goog-api-key"], "server-only");
    const input = JSON.parse(JSON.parse(options.body).input);
    assert.equal(input.crop.name, "Himsagar Mango");
    assert.equal(input.farm.farmName, "Padma Green Cooperative");
    return response({
      steps: [{ type: "model_output", content: [{ type: "text", text: JSON.stringify({
        headline: "Rajshahi Himsagar Mango", description: "Naturally ripened orchard mango.", highlights: ["Picked to order"],
      }) }] }],
    });
  });
  return generate({
    language: "en",
    crop: { name: "Himsagar Mango", category: "Fruit", season: "Summer", description: "Signature mango" },
    farm: { farmName: "Padma Green Cooperative", district: "Rajshahi" },
    batch: { district: "Rajshahi", quantityKg: 2000, priceBdtPerKg: 120, harvestDate: "2026-06-10" },
  }).then(result => {
    assert.equal(result.headline, "Rajshahi Himsagar Mango");
    assert.deepEqual(result.highlights, ["Picked to order"]);
  });
});

test("AI copywriter handles rate limits and malformed provider answers", async () => {
  const limited = createHarvestCopyGenerator({ apiKey: "k", model: "gemini-2.5-flash" }, async () => response({}, 429));
  await assert.rejects(limited({}), (error) => error instanceof AssistantError && error.status === 429);
  const malformed = createHarvestCopyGenerator({ apiKey: "k", model: "gemini-2.5-flash" }, async () => response({ steps: [] }));
  await assert.rejects(malformed({}), (error) => error instanceof AssistantError && error.status === 503);
});
