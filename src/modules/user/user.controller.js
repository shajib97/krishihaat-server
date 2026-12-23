import * as userService from "./user.service.js";

export async function getMyAccount(req, res) {
  res.json({ success: true, user: await userService.getAccountByEmail(req.user.email) });
}

export async function updateMyAccount(req, res) {
  res.json({ success: true, user: await userService.updateProfile(req.user.email, req.body) });
}

export async function getUsers(req, res) {
  res.json({ success: true, ...await userService.listUsers(req.query) });
}

export async function verifyOperatorAccount(req, res) {
  res.json({ success: true, user: await userService.setOperatorVerification(req.params.id, req.body) });
}
