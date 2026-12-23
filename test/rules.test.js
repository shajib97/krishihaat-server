import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { checkOrderRules, orderTotal } from "../src/modules/order/order.service.js";
import { isValidPaymentFor } from "../src/modules/payment/sslcommerz.js";
import { amount, district, startOfBangladeshToday, wholeNumber } from "../src/utils/validate.js";
import { createApp } from "../src/app.js";

const DAY = 86400000;
const openBatch = { status: "open", harvestDate: new Date(Date.now() + 5 * DAY), availableKg: 100, minOrderKg: 5 };

test("order total is quantity × price + delivery charge, rounded to paisa", () => {
  assert.equal(orderTotal(10, 120, 120), 1320);
  assert.equal(orderTotal(3, 33.33, 0), 99.99);
});

test("pre-order rules: open batch, harvest date not passed, whole kg within limits", () => {
  assert.doesNotThrow(() => checkOrderRules(openBatch, 5));
  assert.doesNotThrow(() => checkOrderRules(openBatch, 100));
  assert.throws(() => checkOrderRules(openBatch, 4), /minimum order is 5/);
  assert.throws(() => checkOrderRules(openBatch, 101), /Only 100 kg/);
  assert.throws(() => checkOrderRules(openBatch, 5.5), /whole number/);
  assert.throws(() => checkOrderRules({ ...openBatch, status: "dispatched" }, 5), /no longer open/);
  assert.throws(() => checkOrderRules({ ...openBatch, availableKg: 0 }, 5), /sold out/);
  assert.throws(() => checkOrderRules({ ...openBatch, harvestDate: new Date(Date.now() - 2 * DAY) }, 5), /harvest date has passed/);
  assert.throws(() => checkOrderRules(null, 5), /not found/);
});

test("a harvest today is still orderable (Bangladesh day)", () => {
  assert.doesNotThrow(() => checkOrderRules({ ...openBatch, harvestDate: startOfBangladeshToday() }, 5));
});

test("SSLCommerz validation must match the order's tran_id, amount and currency", () => {
  const order = { tranId: "KH" + "a".repeat(24), totalAmount: 1320 };
  const valid = { status: "VALID", tran_id: order.tranId, amount: "1320.00", currency: "BDT" };
  assert.equal(isValidPaymentFor(order, valid), true);
  assert.equal(isValidPaymentFor(order, { ...valid, status: "VALIDATED" }), true);
  assert.equal(isValidPaymentFor(order, { ...valid, amount: "10.00" }), false);
  assert.equal(isValidPaymentFor(order, { ...valid, tran_id: "KH" + "b".repeat(24) }), false);
  assert.equal(isValidPaymentFor(order, { ...valid, currency: "USD" }), false);
  assert.equal(isValidPaymentFor(order, { ...valid, status: "INVALID_TRANSACTION" }), false);
  assert.equal(isValidPaymentFor(order, null), false);
});

test("input validation helpers", () => {
  assert.equal(wholeNumber("12", "Kg", { min: 1 }), 12);
  assert.throws(() => wholeNumber(0, "Kg", { min: 1 }), /whole number/);
  assert.equal(amount("120.555", "Price"), 120.56);
  assert.throws(() => amount(0, "Price", { allowZero: false }), /greater than 0/);
  assert.equal(district("Rajshahi"), "Rajshahi");
  assert.throws(() => district("Atlantis"), /64 districts/);
});

test("protected routes: no or invalid token → 401", async () => {
  const auth = { api: { verifyJWT: async () => ({ payload: null }) } };
  const authDb = { collection: () => ({ findOne: async () => null }) };
  const server = createApp({ auth, authDb }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    for (const [method, path] of [["GET", "/api/orders/my"], ["POST", "/api/batches"], ["GET", "/api/admin/stats"], ["GET", "/api/payments/my"]]) {
      assert.equal((await fetch(base + path, { method })).status, 401, path);
      assert.equal((await fetch(base + path, { method, headers: { Authorization: "Bearer bad.token" } })).status, 401, path);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
