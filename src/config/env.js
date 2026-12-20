export class ConfigurationError extends Error {}

export function readConfig(env = process.env) {
  const port = Number(env.PORT || 5000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigurationError("PORT must be a valid TCP port.");
  }
  if (!env.MONGODB_URI) throw new ConfigurationError("MONGODB_URI is required.");
  if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) {
    throw new ConfigurationError("BETTER_AUTH_SECRET must contain at least 32 characters.");
  }

  const clientUrl = new URL(env.CLIENT_URL || "http://localhost:3000").origin;
  const extraOrigins = (env.CLIENT_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map((origin) => new URL(origin).origin);
  const trustedOrigins = [...new Set([clientUrl, ...extraOrigins])];

  return {
    port,
    host: env.HOST || "127.0.0.1",
    clientUrl,
    trustedOrigins,
    authSecret: env.BETTER_AUTH_SECRET,
    mongoUri: env.MONGODB_URI,
    databaseName: env.MONGODB_DB || "krishihaat",
    transactions: env.MONGODB_TRANSACTIONS !== "false",
    trustProxy: env.AUTH_TRUST_PROXY === "true",
  };
}
