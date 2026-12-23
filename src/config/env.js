export class ConfigurationError extends Error {}

// SSLCommerz sandbox. Its success/fail/cancel URLs point at this server (SERVER_URL),
// which must be the deployed API address in production, not localhost.
export function readPaymentConfig(env, port) {
  const serverUrl = new URL(env.SERVER_URL || "http://localhost:" + port).origin;
  const ssl = env.SSLCOMMERZ_STORE_ID && env.SSLCOMMERZ_STORE_PASSWORD
    ? { storeId: env.SSLCOMMERZ_STORE_ID.trim(), storePassword: env.SSLCOMMERZ_STORE_PASSWORD.trim() }
    : null;
  return { ssl, serverUrl };
}

function readEmailConfig(env, trustedOrigins, clientUrl) {
  const configured = [env.SMTP_HOST, env.SMTP_USER, env.SMTP_PASSWORD, env.EMAIL_FROM].some(Boolean);
  const requireVerification = env.AUTH_REQUIRE_EMAIL_VERIFICATION === "true";
  const publicUrl = new URL(env.AUTH_PUBLIC_URL || clientUrl).origin;
  if (!trustedOrigins.includes(publicUrl)) {
    throw new ConfigurationError("AUTH_PUBLIC_URL must be a trusted frontend origin.");
  }
  if (!configured) {
    if (requireVerification) throw new ConfigurationError("Email verification requires an SMTP configuration.");
    return { smtp: null, requireVerification, publicUrl };
  }

  if (!env.SMTP_HOST || !env.EMAIL_FROM || Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASSWORD)) {
    throw new ConfigurationError("SMTP_HOST and EMAIL_FROM are required; SMTP_USER and SMTP_PASSWORD must be provided together.");
  }
  const port = Number(env.SMTP_PORT || 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigurationError("SMTP_PORT must be a valid TCP port.");
  }
  return {
    smtp: {
      host: env.SMTP_HOST,
      port,
      secure: env.SMTP_SECURE === undefined ? port === 465 : env.SMTP_SECURE === "true",
      user: env.SMTP_USER,
      password: env.SMTP_PASSWORD,
      from: env.EMAIL_FROM,
    },
    requireVerification,
    publicUrl,
  };
}

export function readGoogleConfig(env) {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new ConfigurationError("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured together.");
  }
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function readGeminiConfig(env) {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  const model = env.GEMINI_MODEL?.trim() || "gemini-3.1-flash-lite";
  if (!/^gemini-[a-z0-9.-]{1,70}$/.test(model)) {
    throw new ConfigurationError("GEMINI_MODEL must be a valid Gemini model identifier.");
  }
  return { apiKey, model };
}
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
    email: readEmailConfig(env, trustedOrigins, clientUrl),
    payment: readPaymentConfig(env, port),
    google: readGoogleConfig(env),
    assistant: readGeminiConfig(env),
  };
}
