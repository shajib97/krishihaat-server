import "dotenv/config";
import { createApp } from "./app.js";
import { createAuth } from "./config/auth.js";
import { connectDatabase } from "./config/database.js";
import { ConfigurationError, readConfig } from "./config/env.js";
import { createSslCommerz } from "./modules/payment/sslcommerz.js";
import { createGeminiGenerator, createHarvestCopyGenerator } from "./modules/ai/gemini.js";

let database;
try {
  const config = readConfig();
  database = await connectDatabase(config);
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

  const server = app.listen(config.port, config.host, () => {
    console.log("MongoDB connected; KrishiHaat API listening on port " + config.port);
  });

  server.on("error", async (error) => {
    console.error("Unable to start the API:", error.code || error.name);
    await database.close();
    process.exitCode = 1;
  });

  const shutdown = () => server.close(async () => {
    await database.close();
    process.exitCode = 0;
  });
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
} catch (error) {
  if (database) await database.close();
  console.error("Server startup failed:", error instanceof ConfigurationError ? error.message : error.code || error.name || error);
  process.exitCode = 1;
}
