// Vercel serverless entry: every request is rewritten here (see vercel.json).
// The MongoDB connection and app are created once per warm instance and reused.
import { buildServer } from "../src/bootstrap.js";
import { ConfigurationError, readConfig } from "../src/config/env.js";

let ready;

function getApp() {
  // Indexes are created by `npm run seed`, so cold starts skip that step.
  ready ??= buildServer(readConfig(), { buildIndexes: false }).then(({ app }) => app);
  ready.catch(() => { ready = undefined; });
  return ready;
}

export default async function handler(req, res) {
  try {
    const app = await getApp();
    return app(req, res);
  } catch (error) {
    console.error("API startup failed:", error instanceof ConfigurationError ? error.message : error.code || error.name || error);
    res.statusCode = 503;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ message: "The API is not available right now." }));
  }
}
