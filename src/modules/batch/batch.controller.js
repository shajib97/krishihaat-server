import * as batchService from "./batch.service.js";

export async function getBatches(req, res) {
  res.json({ success: true, ...await batchService.listOpenBatches(req.query) });
}

export async function getBatch(req, res) {
  res.json({ success: true, batch: await batchService.getBatch(req.params.id) });
}

export async function getBatchReviews(req, res) {
  res.json({ success: true, reviews: await batchService.getBatchReviews(req.params.id) });
}

export async function createBatch(req, res) {
  res.status(201).json({ success: true, batch: await batchService.createBatch(req.user, req.body) });
}

export async function updateBatch(req, res) {
  res.json({ success: true, batch: await batchService.updateBatch(req.user, req.params.id, req.body) });
}

export async function deleteBatch(req, res) {
  await batchService.deleteBatch(req.user, req.params.id);
  res.json({ success: true, message: "Batch deleted." });
}

export async function updateBatchStatus(req, res) {
  res.json({ success: true, batch: await batchService.updateBatchStatus(req.user, req.params.id, req.body) });
}

export async function getBatchOrders(req, res) {
  res.json({ success: true, ...await batchService.getBatchOrders(req.user, req.params.id, req.query) });
}

export async function getMyBatches(req, res) {
  res.json({ success: true, ...await batchService.listOperatorBatches(req.user, req.query) });
}

export async function getAllBatches(req, res) {
  res.json({ success: true, ...await batchService.listAllBatches(req.query) });
}
