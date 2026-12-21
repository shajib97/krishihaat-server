import { createHmac, timingSafeEqual } from "node:crypto";

const SSL = "https://sandbox.sslcommerz.com";
const STRIPE = "https://api.stripe.com";

export class GatewayError extends Error {}
export class GatewayRejectedError extends GatewayError {}

async function jsonRequest(fetcher, url, options = {}) {
  try {
    const response = await fetcher(url, { ...options, redirect: "error", signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new GatewayError("Payment provider returned an error.");
    return await response.json();
  } catch {
    throw new GatewayError("Payment status could not be verified with the provider.");
  }
}

function checkoutUrl(value, hostname) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && url.hostname === hostname && !url.username && !url.password && !url.port) return url.href;
  } catch {}
  throw new GatewayError("Invalid hosted checkout URL.");
}

function sslAmount(value) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) return null;
  const amount = Number(match[1] + (match[2] || "").padEnd(2, "0"));
  return Number.isSafeInteger(amount) ? amount : null;
}

function sslValidation(data, payment) {
  if (!["VALID", "VALIDATED"].includes(data?.status)) return null;
  if (data.APIConnect !== undefined && data.APIConnect !== "DONE") throw new GatewayError("SSLCommerz validation was unsuccessful.");
  if (data.tran_id !== payment.merchantReference || sslAmount(data.amount) !== payment.amountMinor ||
      data.currency !== payment.currency || typeof data.val_id !== "string" || !data.val_id ||
      !["0", "1"].includes(String(data.risk_level))) {
    throw new GatewayError("SSLCommerz transaction does not match the order.");
  }
  return { status: "succeeded", transactionId: data.val_id, risky: String(data.risk_level) === "1" };
}

function sslGateway(config, origin, fetcher) {
  const credentials = { store_id: config.id, store_passwd: config.password };
  async function validate(payment, valId) {
    const query = new URLSearchParams({ ...credentials, val_id: valId, v: "1", format: "json" });
    const result = await jsonRequest(fetcher, SSL + "/validator/api/validationserverAPI.php?" + query);
    return sslValidation(result, payment);
  }
  return {
    async start(payment, order, user, batch, farm) {
      const endpoint = origin + "/api/payments/sslcommerz/";
      const delivery = order.fulfillment.method === "delivery";
      const address = delivery ? order.fulfillment.address : (farm?.address || batch.district);
      const postcode = address.match(/(?:^|\D)(\d{4})\s*$/)?.[1];
      const segments = address.split(",").map(part => part.trim()).filter(Boolean);
      const city = delivery && segments.length > 1 ? segments[segments.length - (postcode ? 2 : 1)] : batch.district;
      const addressCharacters = Array.from(address);
      const firstLine = addressCharacters.slice(0, 50).join("");
      const secondLine = addressCharacters.slice(50, 100).join("");
      const contactName = Array.from(order.fulfillment.contactName).slice(0, 50).join("");
      const contactPhone = order.fulfillment.contactPhone.replace(/[ ().-]/g, "");
      const gatewayCity = Array.from(city).slice(0, 50).join("");
      const data = new URLSearchParams({
        ...credentials,
        total_amount: (payment.amountMinor / 100).toFixed(2), currency: payment.currency,
        tran_id: payment.merchantReference, success_url: endpoint + "return",
        fail_url: endpoint + "return", cancel_url: endpoint + "return", ipn_url: endpoint + "ipn",
        cus_name: contactName, cus_email: user.email,
        cus_add1: firstLine, ...(secondLine ? { cus_add2: secondLine } : {}), cus_city: gatewayCity, cus_country: "Bangladesh",
        ...(postcode ? { cus_postcode: postcode } : {}), cus_phone: contactPhone,
        shipping_method: delivery ? "Courier" : "NO",
        ...(delivery ? { ship_name: contactName, ship_add1: firstLine, ...(secondLine ? { ship_add2: secondLine } : {}),
          ship_city: gatewayCity, ...(postcode ? { ship_postcode: postcode } : {}), ship_country: "Bangladesh" } : {}),
        product_name: order.cropName, product_category: "Agriculture", product_profile: "general",
      });
      const response = await jsonRequest(fetcher, SSL + "/gwprocess/v4/api.php", { method: "POST", body: data });
      if (response.status === "FAILED") throw new GatewayRejectedError("SSLCommerz rejected checkout.");
      if (response.status !== "SUCCESS" || typeof response.sessionkey !== "string" || !response.sessionkey) {
        throw new GatewayError("SSLCommerz did not create a checkout session.");
      }
      return { checkoutUrl: checkoutUrl(response.GatewayPageURL, "sandbox.sslcommerz.com"), sessionId: response.sessionkey };
    },
    async verify(payment, _checkout, valId) {
      if (typeof valId === "string" && /^[\w-]{1,255}$/.test(valId)) {
        const verified = await validate(payment, valId);
        if (verified) return verified;
      }
      const query = new URLSearchParams({ ...credentials, tran_id: payment.merchantReference, v: "1", format: "json" });
      const response = await jsonRequest(fetcher, SSL + "/validator/api/merchantTransIDvalidationAPI.php?" + query);
      const records = (Array.isArray(response.element) ? response.element : [response]).filter(record =>
        record.tran_id === payment.merchantReference);
      for (const record of records) {
        if (["VALID", "VALIDATED"].includes(record.status) && typeof record.val_id === "string") {
          const verified = await validate(payment, record.val_id);
          if (verified) return verified;
        }
      }
      // Only an authenticated provider response can close a failed/cancelled reservation.
      if (records.length && records.every(record => ["FAILED", "CANCELLED"].includes(record.status))) {
        return { status: records.some(record => record.status === "FAILED") ? "failed" : "cancelled" };
      }
      return null;
    },
  };
}

function stripeGateway(config, origin, fetcher) {
  const headers = { Authorization: "Bearer " + config.key };
  return {
    async start(payment, order, user) {
      const result = origin + "/payment/result?orderId=" + order._id.toString();
      const data = new URLSearchParams({
        mode: "payment", client_reference_id: payment.merchantReference,
        "metadata[merchant_reference]": payment.merchantReference,
        "payment_method_types[0]": "card", "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": "bdt",
        "line_items[0][price_data][unit_amount]": String(payment.amountMinor),
        "line_items[0][price_data][product_data][name]": order.cropName,
        customer_email: user.email, success_url: result, cancel_url: result,
        "adaptive_pricing[enabled]": "false",
        expires_at: String(Math.floor(Date.now() / 1000) + 31 * 60),
      });
      const response = await jsonRequest(fetcher, STRIPE + "/v1/checkout/sessions", {
        method: "POST", headers: { ...headers, "Idempotency-Key": payment.merchantReference }, body: data,
      });
      if (response.livemode !== false || typeof response.id !== "string" || !response.id.startsWith("cs_test_")) {
        throw new GatewayError("Stripe did not return a sandbox checkout session.");
      }
      return { checkoutUrl: checkoutUrl(response.url, "checkout.stripe.com"), sessionId: response.id };
    },
    async verify(payment, checkout) {
      if (!checkout.providerSessionId?.startsWith("cs_test_")) return null;
      const data = await jsonRequest(fetcher, STRIPE + "/v1/checkout/sessions/" + encodeURIComponent(checkout.providerSessionId), { headers });
      if (data.id !== checkout.providerSessionId || data.livemode !== false || data.mode !== "payment" ||
          data.client_reference_id !== payment.merchantReference || data.metadata?.merchant_reference !== payment.merchantReference ||
          data.amount_total !== payment.amountMinor || data.currency !== "bdt") {
        throw new GatewayError("Stripe transaction does not match the order.");
      }
      if (data.status === "complete" && data.payment_status === "paid" && typeof data.payment_intent === "string") {
        return { status: "succeeded", transactionId: data.payment_intent };
      }
      return data.status === "expired" ? { status: "cancelled" } : null;
    },
  };
}

export function createPaymentGateways(config = {}, fetcher = fetch) {
  return {
    ...(config.ssl ? { sslcommerz: sslGateway(config.ssl, config.origin, fetcher) } : {}),
    ...(config.stripe ? { stripe: stripeGateway(config.stripe, config.origin, fetcher) } : {}),
  };
}

export function verifyStripeWebhook(body, signature, secret) {
  if (!Buffer.isBuffer(body) || !secret || typeof signature !== "string") return null;
  const parts = signature.split(",");
  const timestamp = parts.find(part => part.startsWith("t="))?.slice(2);
  if (!/^\d+$/.test(timestamp || "") || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return null;
  const expected = createHmac("sha256", secret).update(timestamp + ".").update(body).digest();
  const valid = parts.some(part => {
    if (!/^v1=[a-f0-9]{64}$/i.test(part)) return false;
    return timingSafeEqual(expected, Buffer.from(part.slice(3), "hex"));
  });
  if (!valid) return null;
  try { return JSON.parse(body.toString("utf8")); } catch { return null; }
}
