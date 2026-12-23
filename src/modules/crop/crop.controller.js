import * as cropService from "./crop.service.js";

export async function getActiveCrops(_req, res) {
  res.json({ success: true, crops: await cropService.listActiveCrops() });
}

export async function getAllCrops(req, res) {
  res.json({ success: true, crops: await cropService.listAllCrops(req.query) });
}

export async function createCrop(req, res) {
  res.status(201).json({ success: true, crop: await cropService.createCrop(req.body) });
}

export async function updateCrop(req, res) {
  res.json({ success: true, crop: await cropService.updateCrop(req.params.id, req.body) });
}

export async function deleteCrop(req, res) {
  await cropService.deleteCrop(req.params.id);
  res.json({ success: true, message: "Crop deleted." });
}
