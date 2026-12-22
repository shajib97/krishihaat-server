import test from "node:test";
import assert from "node:assert/strict";
import { parseBatchBody } from "../src/modules/batches/batch-validation.js";
import { batchTerms } from "../src/modules/batches/batch-terms.js";
import { parsePreorderBody } from "../src/modules/orders/order-validation.js";

const batch = {
  cropId: "000000000000000000000001", expectedHarvestAt: "2027-01-01T00:00:00.000Z",
  totalQuantityGrams: 10000, priceMinorPerKg: 6500,
};

test("batch terms are validated and old documents have sensible defaults", () => {
  assert.deepEqual(batchTerms(batch), { minimumOrderGrams: 1000, deliveryFeeMinor: 0 });
  const { values } = parseBatchBody({ ...batch, minimumOrderGrams: 2000, deliveryFeeMinor: 4500 });
  assert.equal(values.minimumOrderGrams, 2000);
  assert.equal(values.deliveryFeeMinor, 4500);
  assert.throws(() => parseBatchBody({ ...batch, minimumOrderGrams: 11000 }));
  assert.throws(() => parseBatchBody({ ...batch, deliveryFeeMinor: -1 }));
  assert.throws(() => parseBatchBody({ ...batch, deliveryFeeMinor: 1.5 }));
});

test("checkout accepts a fee expectation and rejects invalid fee input", () => {
  const purchase = {
    requestId: "00000000-0000-0000-0000-000000000001", batchId: "000000000000000000000001",
    quantityGrams: 2000, expectedPriceMinorPerKg: 6500,
    fulfillment: { method: "collection", contactName: "Test", contactPhone: "01712345678" },
  };
  assert.equal(parsePreorderBody(purchase).expectedDeliveryFeeMinor, 0);
  assert.equal(parsePreorderBody({ ...purchase, expectedDeliveryFeeMinor: 4500 }).expectedDeliveryFeeMinor, 4500);
  assert.throws(() => parsePreorderBody({ ...purchase, expectedDeliveryFeeMinor: -1 }));
});
