import { AppError } from "../../utils/AppError.js";

const SANDBOX = "https://sandbox.sslcommerz.com";

export class GatewayError extends AppError {
  constructor(message = "The payment gateway is unavailable. Please try again.") {
    super(503, message);
    this.name = "GatewayError";
  }
}

async function requestJson(fetcher, url, init) {
  let response;
  try {
    response = await fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(20000) });
  } catch {
    throw new GatewayError();
  }
  if (!response.ok) throw new GatewayError();
  try {
    return await response.json();
  } catch {
    throw new GatewayError();
  }
}

// SSLCommerz sandbox (Module 59). The store credentials stay on the server.
export function createSslCommerz({ storeId, storePassword }, fetcher = fetch) {
  const credentials = { store_id: storeId, store_passwd: storePassword };

  return {
    // Starts a payment and returns SSLCommerz's GatewayPageURL.
    async init({ order, serverUrl }) {
      const callback = serverUrl + "/api/payment/";
      const data = new URLSearchParams({
        ...credentials,
        total_amount: order.totalAmount.toFixed(2),
        currency: "BDT",
        tran_id: order.tranId,
        success_url: callback + "success",
        fail_url: callback + "fail",
        cancel_url: callback + "cancel",
        ipn_url: callback + "ipn",
        cus_name: order.buyerName.slice(0, 50),
        cus_email: order.buyerEmail.slice(0, 50),
        cus_add1: order.deliveryAddress.slice(0, 50),
        cus_city: order.deliveryDistrict,
        cus_country: "Bangladesh",
        cus_phone: order.buyerPhone.replace(/[ ().-]/g, ""),
        shipping_method: "NO",
        product_name: order.cropName.slice(0, 50),
        product_category: "Agriculture",
        product_profile: "general",
      });
      const result = await requestJson(fetcher, SANDBOX + "/gwprocess/v4/api.php", { method: "POST", body: data });
      if (result?.status !== "SUCCESS" || typeof result.GatewayPageURL !== "string") {
        throw new AppError(502, result?.failedreason ? "SSLCommerz: " + String(result.failedreason).slice(0, 150) : "SSLCommerz could not start the payment.");
      }
      const url = new URL(result.GatewayPageURL);
      if (url.protocol !== "https:" || !url.hostname.endsWith("sslcommerz.com")) throw new GatewayError();
      return url.href;
    },

    // Validation API: confirms the payment with val_id.
    async validate(valId) {
      if (typeof valId !== "string" || !/^[\w-]{1,255}$/.test(valId)) return null;
      const query = new URLSearchParams({ val_id: valId, ...credentials, v: "1", format: "json" });
      return requestJson(fetcher, SANDBOX + "/validator/api/validationserverAPI.php?" + query);
    },

    // Transaction query by tran_id: finds a VALID payment if the success redirect was missed.
    async findValidTransaction(tranId) {
      const query = new URLSearchParams({ tran_id: tranId, ...credentials, format: "json" });
      const result = await requestJson(fetcher, SANDBOX + "/validator/api/merchantTransIDvalidationAPI.php?" + query);
      const records = Array.isArray(result?.element) ? result.element : [];
      return records.find((record) => record.tran_id === tranId && ["VALID", "VALIDATED"].includes(record.status)) ?? null;
    },
  };
}

// Never trust the client: the validated amount, currency and tran_id must match the order.
export function isValidPaymentFor(order, validation) {
  return Boolean(validation) && ["VALID", "VALIDATED"].includes(validation.status) &&
    validation.tran_id === order.tranId && validation.currency === "BDT" &&
    Math.abs(Number(validation.amount) - order.totalAmount) < 0.01;
}
