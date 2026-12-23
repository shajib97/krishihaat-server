import express from "express";
import cors from "cors";
import { toNodeHandler } from "better-auth/node";
import userRoutes from "./modules/user/user.route.js";
import cropRoutes from "./modules/crop/crop.route.js";
import batchRoutes from "./modules/batch/batch.route.js";
import orderRoutes from "./modules/order/order.route.js";
import paymentRoutes from "./modules/payment/payment.route.js";
import statsRoutes from "./modules/stats/stats.route.js";
import aiRoutes from "./modules/ai/ai.route.js";
import { errorHandler, notFoundHandler } from "./middlewares/errorHandler.js";

export function createApp({
  auth = null,
  authDb = null,
  trustedOrigins = [process.env.CLIENT_URL || "http://localhost:3000"],
  trustProxy = false,
  googleEnabled = false,
  paymentGateway = null,
  serverUrl = "http://localhost:5000",
  ai = null,
} = {}) {
  const app = express();
  app.disable("x-powered-by");
  if (trustProxy) app.set("trust proxy", "loopback");

  // Shared services for controllers and middlewares.
  Object.assign(app.locals, { auth, authDb, paymentGateway, serverUrl, clientUrl: trustedOrigins[0], ai });

  // CORS: only the trusted client origins (add the production domain in CLIENT_URL / CLIENT_ORIGINS).
  // SSLCommerz posts its callbacks from its own origin, so those routes allow any origin.
  app.use("/api/payment", cors({ origin: true }));
  app.use(cors({
    origin: (origin, callback) => callback(null, !origin || trustedOrigins.includes(origin)),
    credentials: true,
  }));

  app.get("/api/auth/options", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({ success: true, google: Boolean(auth && googleEnabled) });
  });

  // BetterAuth reads the raw request before Express parses JSON.
  if (auth) {
    const handleAuth = toNodeHandler(auth);
    app.all("/api/auth/{*splat}", (req, res) => {
      req.headers["x-krishi-client-ip"] = req.ip || req.socket.remoteAddress || "";
      res.set("Cache-Control", "no-store");
      return handleAuth(req, res);
    });
  } else {
    app.all("/api/auth/{*splat}", (_req, res) => res.status(503).json({ success: false, message: "Authentication service is unavailable" }));
  }

  app.use(express.json({ limit: "200kb" }));
  app.use(express.urlencoded({ extended: false }));

  app.get("/", (_req, res) => res.json({ success: true, message: "KrishiHaat API" }));
  app.get("/api/health", (_req, res) => res.json({ success: true, message: "KrishiHaat API is running" }));

  // Feature modules (Module 57 pattern): route → controller → service → Mongoose model.
  for (const routes of [userRoutes, cropRoutes, batchRoutes, orderRoutes, paymentRoutes, statsRoutes, aiRoutes]) {
    app.use("/api", routes);
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

// Lets the health test run without a database.
export default createApp();
