import test from "node:test";
import assert from "node:assert/strict";
import { createBuyerReviewRouter, createPublicReviewRouter } from "../src/modules/reviews/review.routes.js";

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

async function dispatch(router, path, method, body, auth = { user: { id: "owner-1", name: "Nusrat Jahan" } }, params = {}) {
  const req = { body, auth, params, query: {} };
  const route = router.stack.find(layer => layer.route?.path === path && layer.route.methods[method]);
  assert.ok(route, "Route not found: " + method + " " + path);
  const handlers = route.route.stack.map(layer => layer.handle);
  let index = 0;
  const res = mockRes();
  async function next(error) {
    if (error) throw error;
    const handler = handlers[index++];
    if (!handler) return;
    await handler(req, res, next);
  }
  await next();
  return res;
}

test("buyer review route validates rating, comment and order ownership", async () => {
  let inserted = null;
  const orderId = "6b29115ff15991d586869f33";
  const collection = {
    insertOne: async (doc) => { inserted = doc; return { insertedId: doc._id }; },
  };
  const db = {
    collection: (name) => name === "orders" ? {
      findOne: async ({ _id, buyerId }) => buyerId === "owner-1" && _id.toHexString() === orderId
        ? { _id, buyerId, batchId: _id, status: "completed" } : null,
    } : collection,
  };
  const router = createBuyerReviewRouter({ db });

  const invalidRating = await dispatch(router, "/", "post", { orderId, rating: 6, comment: "Great" });
  assert.equal(invalidRating.statusCode, 400);
  const invalidOrder = await dispatch(router, "/", "post", { orderId, rating: 5, comment: "Great" }, { user: { id: "someone-else", name: "Other" } });
  assert.equal(invalidOrder.statusCode, 404);
  const valid = await dispatch(router, "/", "post", { orderId, rating: 5, comment: "Fresh and sweet!" });
  assert.equal(valid.statusCode, 201);
  assert.equal(inserted.rating, 5);
  assert.equal(inserted.buyerName, "Nusrat Jahan");
});

test("public review route rejects invalid batch identifiers", async () => {
  const router = createPublicReviewRouter({ db: { collection: () => ({}) } });
  const res = await dispatch(router, "/:batchId", "get", undefined, undefined, { batchId: "not-an-id" });
  assert.equal(res.statusCode, 400);
});
