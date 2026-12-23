import "dotenv/config";
import { buildServer } from "./bootstrap.js";
import { ConfigurationError, readConfig } from "./config/env.js";

let database;
try {
  const config = readConfig();
  const built = await buildServer(config);
  database = built.database;

  const server = built.app.listen(config.port, config.host, () => {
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
