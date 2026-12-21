export function readPaymentConfig(env, trustedOrigins, clientUrl) {
  const mode = env.PAYMENT_PROVIDER || "auto";
  if (!["auto", "sslcommerz", "stripe", "disabled"].includes(mode)) {
    throw new Error("Invalid PAYMENT_PROVIDER.");
  }
  const ssl =
    env.SSLCOMMERZ_STORE_ID && env.SSLCOMMERZ_STORE_PASSWORD
      ? { id: env.SSLCOMMERZ_STORE_ID, password: env.SSLCOMMERZ_STORE_PASSWORD }
      : null;
  const stripe = /^sk_test_|^rk_test_/.test(env.STRIPE_SECRET_KEY || "")
    ? { key: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET }
    : null;
  const origin = new URL(env.PAYMENT_PUBLIC_URL || clientUrl).origin;
  if (!trustedOrigins.includes(origin))
    throw new Error("PAYMENT_PUBLIC_URL must be a trusted frontend origin.");
  const url = new URL(origin);
  if (
    url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(url.hostname)
    )
  ) {
    throw new Error("Payment return URL must use HTTPS outside localhost.");
  }
  const provider =
    mode === "auto"
      ? ssl
        ? "sslcommerz"
        : stripe
          ? "stripe"
          : null
      : mode === "sslcommerz" && ssl
        ? mode
        : mode === "stripe" && stripe
          ? mode
          : null;
  return { provider, ssl, stripe, origin };
}
