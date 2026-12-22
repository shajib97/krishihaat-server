import test from "node:test";
import assert from "node:assert/strict";
import { cropCategories, cropCategoryFilter, normalizeCropCategory } from "../src/config/crop-categories.js";
import { parseCropBody } from "../src/modules/crops/crop-validation.js";
import { parseBatchBody } from "../src/modules/batches/batch-validation.js";
import { parseMarketplaceQuery } from "../src/modules/marketplace/marketplace-validation.js";

test("the six assignment categories accept legacy values without losing existing listings", () => {
  assert.deepEqual(cropCategories, ["Fruit", "Vegetable", "Rice & Grain", "Fish", "Honey & Dairy", "Spice"]);
  assert.equal(normalizeCropCategory("Vegetables"), "Vegetable");
  assert.deepEqual(cropCategoryFilter("Vegetable"), { $in: ["Vegetable", "Vegetables"] });
  assert.deepEqual(parseMarketplaceQuery({ category: "Vegetables" }).joinedFilter["crop.category"], cropCategoryFilter("Vegetable"));
  const crop = parseCropBody({ name: "River fish", category: "Fish", description: "Local catch.", season: "July to September" });
  assert.equal(crop.category, "Fish");
  assert.equal(crop.season, "July to September");
  assert.throws(() => parseCropBody({ ...crop, category: "Unsupported" }));
});

test("harvest publication metadata accepts a valid image and growing district", () => {
  const batch = {
    cropId: "000000000000000000000001", expectedHarvestAt: "2027-01-01T00:00:00.000Z",
    totalQuantityGrams: 10000, priceMinorPerKg: 6500, title: "Rajshahi mango harvest",
    district: "Rajshahi", imageUrl: "/images/mango.webp",
  };
  const { values } = parseBatchBody(batch);
  assert.equal(values.title, batch.title);
  assert.equal(values.district, batch.district);
  assert.equal(values.imageUrl, batch.imageUrl);
  assert.throws(() => parseBatchBody({ ...batch, district: "Invalid district" }));
  assert.throws(() => parseBatchBody({ ...batch, imageUrl: "javascript:alert(1)" }));
});
