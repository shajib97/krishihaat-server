import express from "express";
import cors from "cors";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { createAccessRouter } from "./modules/access/access.routes.js";
import { createMarketplaceRouter } from "./modules/marketplace/marketplace.routes.js";

export function createApp({
  auth,
  db,
  trustedOrigins = [process.env.CLIENT_URL || "http://localhost:3000"],
  trustProxy = false,
} = {}) {
  const app = express();
  app.disable("x-powered-by");
  if (trustProxy) app.set("trust proxy", "loopback");

  app.use(cors({
    origin: (origin, callback) => callback(null, !origin || trustedOrigins.includes(origin)),
    credentials: true,
  }));

  // Better Auth reads the original request stream before Express parses JSON.
  if (auth) {
    const handleAuth = toNodeHandler(auth);
    app.all("/api/auth/{*splat}", (req, res) => {
      // Express resolves the IP using the configured, trusted proxy boundary.
      req.headers["x-krishi-client-ip"] = req.ip || req.socket.remoteAddress || "";
      res.set("Cache-Control", "no-store");
      return handleAuth(req, res);
    });
  } else {
    app.all("/api/auth/{*splat}", (_req, res) => {
      res.status(503).json({ success: false, message: "Authentication service is unavailable" });
    });
  }

  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));

  app.get("/api/health", (_req, res) => {
    res.status(200).json({ success: true, message: "KrishiHaat API is running" });
  });

  app.get("/api/me", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!auth) return res.status(503).json({ success: false, message: "Authentication service is unavailable" });

    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) return res.status(401).json({ success: false, message: "Authentication required" });
    return res.json({ success: true, user: session.user });
  });

  if (db) app.use("/api/marketplace", createMarketplaceRouter({ db }));

  if (auth && db) {
    app.use("/api", createAccessRouter({ auth, db }));
  }

  app.use((_req, res) => {
    res.status(404).json({ success: false, message: "Route not found" });
  });

  app.use((error, _req, res, _next) => {
    console.error("API request failed:", error.name);
    res.status(500).json({ success: false, message: "Something went wrong" });
  });

  return app;
}

// Allows the existing health test to run without an external database.
export default createApp();
