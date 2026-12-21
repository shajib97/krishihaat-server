import "dotenv/config";
import { createApp } from "./app.js";
import { createAuth } from "./config/auth.js";
import { connectDatabase } from "./config/database.js";
import { ConfigurationError, readConfig } from "./config/env.js";
import { startReservationExpiry } from "./modules/orders/reservation-expiry.js";

let client;
try {
  const config = readConfig();
  const database = await connectDatabase(config);
  client = database.client;
  const auth = createAuth({ ...database, config });
  const app = createApp({ auth, db: database.db, trustedOrigins: config.trustedOrigins, trustProxy: config.trustProxy, paymentConfig: config.payment, googleEnabled: Boolean(config.google), assistantConfig: config.assistant });

  const stopReservationExpiry = startReservationExpiry(database.db);

  const server = app.listen(config.port, config.host, () => {
    console.log("MongoDB connected; KrishiHaat API listening on port " + config.port);
  });

  server.on("error", async (error) => {
    console.error("Unable to start the API:", error.code || error.name);
    await stopReservationExpiry();
    await client.close();
    process.exitCode = 1;
  });

  function shutdown() {
    server.close(async () => {
      await stopReservationExpiry();
      await client.close();
      process.exitCode = 0;
    });
  }

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
} catch (error) {
  if (client) await client.close();
  console.error("Server startup failed:", error instanceof ConfigurationError ? error.message : error.code || error.name);
  process.exitCode = 1;
}
