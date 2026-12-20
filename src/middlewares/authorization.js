import { ObjectId } from "mongodb";
import { isRole, JWT_LIFETIME_SECONDS, JWT_TOKEN_USE } from "../config/jwt.js";

function unauthorized(res, message = "A valid access token is required") {
  res.set("WWW-Authenticate", "Bearer");
  return res.status(401).json({ success: false, message });
}

function forbidden(res, message) {
  return res.status(403).json({ success: false, message });
}

function databaseIds(id) {
  return ObjectId.isValid(id) ? [id, new ObjectId(id)] : [id];
}

function validClaims(payload) {
  const now = Math.floor(Date.now() / 1000);
  return payload?.tokenUse === JWT_TOKEN_USE &&
    typeof payload.sub === "string" && payload.sub.length > 0 && payload.sub.length <= 128 &&
    typeof payload.sid === "string" && payload.sid.length > 0 && payload.sid.length <= 128 &&
    isRole(payload.role) && typeof payload.operatorVerified === "boolean" &&
    Number.isInteger(payload.iat) && Number.isInteger(payload.exp) &&
    payload.iat <= now + 5 && payload.exp > now &&
    payload.exp > payload.iat && payload.exp - payload.iat <= JWT_LIFETIME_SECONDS;
}

export function createJwtAuthenticator({ auth, db }) {
  return async function authenticate(req, res, next) {
    res.set("Cache-Control", "no-store");
    const authorization = req.get("Authorization") || "";
    const match = /^Bearer ([^\s]+)$/i.exec(authorization);
    if (!match || match[1].length > 4096) return unauthorized(res);

    // Better Auth verifies the signature, issuer, and audience using its own JWKS.
    const { payload } = await auth.api.verifyJWT({ body: { token: match[1] } });
    if (!validClaims(payload)) return unauthorized(res, "Invalid or expired access token");

    // A signed JWT remains useless after logout, session expiry, or account removal.
    const [session, user] = await Promise.all([
      db.collection("session").findOne({
        _id: { $in: databaseIds(payload.sid) },
        userId: { $in: databaseIds(payload.sub) },
        expiresAt: { $gt: new Date() },
      }, { projection: { _id: 1 } }),
      db.collection("user").findOne({
        _id: { $in: databaseIds(payload.sub) },
      }, { projection: { name: 1, email: 1, role: 1, operatorVerified: 1 } }),
    ]);

    if (!session || !user || !isRole(user.role)) {
      return unauthorized(res, "Session is no longer active");
    }

    const operatorVerified = user.operatorVerified === true;
    if (payload.role !== user.role || payload.operatorVerified !== operatorVerified) {
      return unauthorized(res, "Access token is stale; obtain a new token");
    }

    req.auth = {
      sessionId: payload.sid,
      user: {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role,
        operatorVerified,
      },
    };

    next();
  };
}

export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.auth) return unauthorized(res);
    if (!allowedRoles.includes(req.auth.user.role)) {
      return forbidden(res, "Your account does not have access to this resource");
    }
    next();
  };
}

export function requireVerifiedOperator(req, res, next) {
  if (!req.auth) return unauthorized(res);
  if (req.auth.user.role !== "operator" || !req.auth.user.operatorVerified) {
    return forbidden(res, "A verified farm operator account is required");
  }
  next();
}
