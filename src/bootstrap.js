// Connects to MongoDB and builds the Express app. Shared by the local server
// (src/server.js) and the Vercel function (api/index.js).
import { createApp } from "./app.js";
import { createAuth } from "./config/auth.js";
import { connectDatabase } from "./config/database.js";
import { createSslCommerz } from "./modules/payment/sslcommerz.js";
import { createGeminiGenerator, createHarvestCopyGenerator } from "./modules/ai/gemini.js";

export async function buildServer(config, { buildIndexes = true } = {}) {
  const database = await connectDatabase(config, { buildIndexes });
  try {
    const auth = createAuth({ client: database.client, db: database.db, config });
    const app = createApp({
      auth,
      authDb: database.db,
      trustedOrigins: config.trustedOrigins,
      trustProxy: config.trustProxy,
      googleEnabled: Boolean(config.google),
      paymentGateway: config.payment.ssl ? createSslCommerz(config.payment.ssl) : null,
      serverUrl: config.payment.serverUrl,
      ai: config.assistant ? { assistant: createGeminiGenerator(config.assistant), writer: createHarvestCopyGenerator(config.assistant) } : null,
    });
    return { app, database };
  } catch (error) {
    await database.close();
    throw error;
  }
}
