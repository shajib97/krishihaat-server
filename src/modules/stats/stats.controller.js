import * as statsService from "./stats.service.js";

export async function getUserStats(req, res) {
  res.json({ success: true, stats: await statsService.buyerStats(req.user.email) });
}

export async function getOperatorStats(req, res) {
  res.json({ success: true, ...await statsService.operatorStats(req.user.email) });
}

export async function getAdminStats(_req, res) {
  res.json({ success: true, ...await statsService.adminStats() });
}

export async function getPublicStats(_req, res) {
  res.json({ success: true, stats: await statsService.publicStats() });
}
