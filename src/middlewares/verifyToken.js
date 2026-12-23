import { ObjectId } from "mongodb";
import { JWT_LIFETIME_SECONDS, JWT_TOKEN_USE } from "../config/jwt.js";

function unauthorized(res, message = "A valid access token is required") {
  res.set("WWW-Authenticate", "Bearer");
  return res.status(401).json({ success: false, message });
}

function ids(value) {
  return ObjectId.isValid(value) ? [value, new ObjectId(value)] : [value];
}

function validClaims(payload) {
  const now = Math.floor(Date.now() / 1000);
  return payload?.tokenUse === JWT_TOKEN_USE &&
    typeof payload.sub === "string" && payload.sub.length > 0 && payload.sub.length <= 128 &&
    typeof payload.sid === "string" && payload.sid.length > 0 && payload.sid.length <= 128 &&
    typeof payload.email === "string" && payload.email.length > 0 &&
    Number.isInteger(payload.exp) && payload.exp > now && payload.exp - (payload.iat ?? 0) <= JWT_LIFETIME_SECONDS;
}

// Reads "Authorization: Bearer <token>", verifies the BetterAuth JWT and puts the
// user's email on req.user. No token or an invalid one → 401.
export async function verifyToken(req, res, next) {
  res.set("Cache-Control", "no-store");
  const { auth, authDb } = req.app.locals;
  if (!auth || !authDb) return res.status(503).json({ success: false, message: "Authentication service is unavailable" });

  const match = /^Bearer ([^\s]+)$/i.exec(req.get("Authorization") || "");
  if (!match || match[1].length > 4096) return unauthorized(res);

  let payload;
  try {
    ({ payload } = await auth.api.verifyJWT({ body: { token: match[1] } }));
  } catch {
    return unauthorized(res, "Invalid or expired access token");
  }
  if (!validClaims(payload)) return unauthorized(res, "Invalid or expired access token");

  // A signed token is useless after logout or session expiry.
  const session = await authDb.collection("session").findOne({
    _id: { $in: ids(payload.sid) }, userId: { $in: ids(payload.sub) }, expiresAt: { $gt: new Date() },
  }, { projection: { _id: 1 } });
  if (!session) return unauthorized(res, "Session is no longer active");

  req.user = { id: payload.sub, email: payload.email.toLowerCase() };
  return next();
}
