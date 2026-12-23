import test from "node:test";
import assert from "node:assert/strict";
import { createGeminiGenerator, AssistantError } from "../src/modules/ai/gemini.js";
import { readGeminiConfig } from "../src/config/env.js";

const config = { apiKey: "test-credential-only", model: "gemini-3.1-flash-lite" };
const input = { role: "user", question: "Find tomatoes", listings: [{ id: "6b29115ff15991d586869f33" }] };

test("Gemini configuration is optional and server-only", () => {
  assert.equal(readGeminiConfig({}), null);
  assert.equal(createGeminiGenerator(null), null);
  assert.deepEqual(readGeminiConfig({ GEMINI_API_KEY: "test-credential-only" }), config);
  assert.throws(() => readGeminiConfig({ GEMINI_API_KEY: "test-credential-only", GEMINI_MODEL: "invalid/model" }));
});

test("Gemini sends scoped marketplace context and parses structured answers", async () => {
  const generate = createGeminiGenerator(config, async (url, request) => {
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/interactions");
    assert.equal(request.headers["x-goog-api-key"], config.apiKey);
    assert.equal(request.redirect, "error");
    const body = JSON.parse(request.body);
    assert.equal(body.store, false);
    assert.equal(body.model, config.model);
    assert.match(body.system_instruction, /KrishiHaat/);
    assert.deepEqual(JSON.parse(body.input), { role: input.role, question: input.question, openBatches: input.listings });
    return Response.json({ steps: [{ type: "model_output", content: [{ type: "text",
      text: JSON.stringify({ answer: "Fresh tomatoes are available.", recommendedIds: ["6b29115ff15991d586869f33"] }) }] }] });
  });
  assert.deepEqual(await generate(input), { answer: "Fresh tomatoes are available.", recommendedIds: ["6b29115ff15991d586869f33"] });
});

test("Gemini errors are bounded and do not expose provider details", async () => {
  for (const status of [429, 403, 500]) {
    const generate = createGeminiGenerator(config, async () => new Response("private provider error", { status }));
    await assert.rejects(generate(input), error => error instanceof AssistantError &&
      error.status === (status === 429 ? 429 : 503) && !error.message.includes("private provider error"));
  }
  const malformed = createGeminiGenerator(config, async () => Response.json({ steps: [{ type: "model_output", content: [{ type: "text", text: "not valid JSON" }] }] }));
  await assert.rejects(malformed(input), AssistantError);
});
