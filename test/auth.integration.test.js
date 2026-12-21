import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { createApp } from "../src/app.js";
import { createAuth } from "../src/config/auth.js";
import { connectDatabase } from "../src/config/database.js";
import { readConfig } from "../src/config/env.js";
import { JWT_AUDIENCE, JWT_ISSUER, JWT_LIFETIME_SECONDS, JWT_TOKEN_USE } from "../src/config/jwt.js";

test("email authentication, JWT claims, role access and session revocation", {
  skip: process.env.RUN_AUTH_INTEGRATION_TESTS !== "1",
}, async () => {
  const configured = readConfig();
  const config = { ...configured, email: { ...configured.email, requireVerification: false } };
  const { client, db } = await connectDatabase(config);
  const auth = createAuth({ client, db, config, sendEmail: null });
  const assistantCalls = [];
  const app = createApp({ auth, db, trustedOrigins: config.trustedOrigins, assistantGenerator: async input => {
    assistantCalls.push(input);
    const first = input.listings[0]?.slug;
    return { answer: "Test response", recommendedSlugs: first ? [first, first, "unpublished-invented-slug"] : ["unpublished-invented-slug"] };
  } });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const suffix = randomUUID();
  const buyerEmail = "krishi-test-buyer-" + suffix + "@example.com";
  const operatorEmail = "krishi-test-operator-" + suffix + "@example.com";
  const rejectedEmail = "krishi-test-invalid-" + suffix + "@example.com";
  const injectedEmail = "krishi-test-injected-" + suffix + "@example.com";
  const password = "Test!" + randomUUID();

  async function request(path, body, cookie, token, method = body ? "POST" : "GET") {
    const headers = { Origin: config.clientUrl };
    if (body) headers["Content-Type"] = "application/json";
    if (cookie) headers.Cookie = cookie;
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch(base + path, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return {
      status: response.status,
      body: await response.json(),
      cookie: response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; "),
    };
  }

  async function issueToken(cookie) {
    const response = await request("/api/auth/token", null, cookie);
    assert.equal(response.status, 200, "Session should issue an access token");
    assert.equal(typeof response.body.token, "string");
    return response.body.token;
  }

  function readClaims(token) {
    return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  }

  try {
    const buyer = await request("/api/auth/sign-up/email", {
      name: "Temporary buyer", email: buyerEmail, password, requestedRole: "buyer", phone: "01712345678", district: "Dhaka",
    });
    assert.equal(buyer.status, 200, JSON.stringify(buyer.body));
    assert.equal(buyer.body.user.role, "buyer");
    assert.ok(buyer.cookie);

    const operator = await request("/api/auth/sign-up/email", {
      name: "Temporary operator", email: operatorEmail, password, requestedRole: "operator", farmName: "Temporary farm", district: "Bogura",
    });
    assert.equal(operator.status, 200, JSON.stringify(operator.body));
    assert.equal(operator.body.user.role, "operator");
    assert.equal(operator.body.user.operatorVerified, false);

    const attempt = await request("/api/auth/sign-up/email", {
      name: "Invalid role", email: rejectedEmail, password, requestedRole: "admin", role: "admin",
    });
    assert.ok(attempt.status >= 400 || attempt.body.user?.role !== "admin");

    const injected = await request("/api/auth/sign-up/email", {
      name: "Injected role", email: injectedEmail, password, requestedRole: "buyer", role: "admin", operatorVerified: true,
    });
    assert.ok(injected.status >= 400 || (injected.body.user?.role === "buyer" && injected.body.user?.operatorVerified === false));

    const wrongPassword = await request("/api/auth/sign-in/email", { email: buyerEmail, password: "Incorrect-password!" });
    assert.ok(wrongPassword.status >= 400);

    const signedIn = await request("/api/auth/sign-in/email", { email: buyerEmail, password });
    assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
    assert.ok(signedIn.cookie);
    assert.equal(signedIn.body.user.role, "buyer");

    const me = await request("/api/me", null, signedIn.cookie);
    assert.equal(me.status, 200);
    assert.equal(me.body.user.email, buyerEmail);
    assert.equal((await request("/api/me")).status, 401);

    await request("/api/auth/update-user", { role: "admin", operatorVerified: true }, signedIn.cookie);
    const afterUpdate = await request("/api/me", null, signedIn.cookie);
    assert.equal(afterUpdate.body.user.role, "buyer");
    assert.equal(afterUpdate.body.user.operatorVerified, false);

    assert.equal((await request("/api/auth/token")).status, 401);
    assert.equal((await request("/api/account")).status, 401);
    assert.equal((await request("/api/account", null, signedIn.cookie)).status, 401);

    const buyerToken = await issueToken(signedIn.cookie);
    const claims = readClaims(buyerToken);
    assert.equal(claims.iss, JWT_ISSUER);
    assert.equal(claims.aud, JWT_AUDIENCE);
    assert.equal(claims.tokenUse, JWT_TOKEN_USE);
    assert.equal(claims.role, "buyer");
    assert.equal(claims.exp - claims.iat, JWT_LIFETIME_SECONDS);
    assert.ok(claims.sid && claims.sub);
    assert.equal(claims.email, undefined);
    assert.equal(claims.password, undefined);

    const keys = await request("/api/auth/jwks");
    assert.equal(keys.status, 200);
    assert.ok(keys.body.keys.length > 0);
    assert.ok(keys.body.keys.every((key) => key.kid && !key.d && !key.privateKey));

    const account = await request("/api/account", null, null, buyerToken);
    assert.equal(account.status, 200);
    assert.equal(account.body.user.email, buyerEmail);
    assert.equal(account.body.user.emailVerified, false);
    assert.equal(account.body.user.phone, "01712345678");
    assert.equal(account.body.user.district, "Dhaka");
    const profile = await request("/api/account", { phone: "+8801712345678", district: "Bogura", address: "Test delivery address" }, null, buyerToken, "PATCH");
    assert.equal(profile.status, 200);
    assert.equal(profile.body.user.phone, "+8801712345678");
    assert.equal(profile.body.user.district, "Bogura");
    assert.equal(profile.body.user.address, "Test delivery address");
    const storedProfile = (await request("/api/account", null, null, buyerToken)).body.user;
    assert.equal(storedProfile.address, "Test delivery address");
    assert.equal((await request("/api/account", { district: "Invalid district" }, null, buyerToken, "PATCH")).status, 400);
    assert.equal((await request("/api/account", { phone: "invalid" }, null, buyerToken, "PATCH")).status, 400);
    assert.equal((await request("/api/account", { image: "https://untrusted.example/photo.jpg" }, null, buyerToken, "PATCH")).status, 400);
    assert.equal((await request("/api/account", { image: "data:image/svg+xml;base64,PHN2Zz4=" }, null, buyerToken, "PATCH")).status, 400);
    const photo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/n9sAAAAASUVORK5CYII=";
    const photoUpdated = await request("/api/account", { image: photo }, null, buyerToken, "PATCH");
    assert.equal(photoUpdated.status, 200);
    assert.equal(photoUpdated.body.user.image, photo);
    assert.equal((await request("/api/account", { image: null }, null, buyerToken, "PATCH")).body.user.image, null);
    const cleared = await request("/api/account", { phone: null, district: null, address: null }, null, buyerToken, "PATCH");
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.user.address, null);
    assert.equal(cleared.body.user.phone, null);
    const updated = await request("/api/account", { name: "  Updated buyer  " }, null, buyerToken, "PATCH");
    assert.equal(updated.status, 200);
    assert.equal(updated.body.user.name, "Updated buyer");
    assert.equal(updated.body.user.email, buyerEmail);
    assert.equal((await request("/api/account", { name: "Invalid", role: "admin" }, null, buyerToken, "PATCH")).status, 400);
    assert.equal((await request("/api/account", { name: "   " }, null, buyerToken, "PATCH")).status, 400);
    assert.equal((await request("/api/account", { name: "Forbidden" }, null, null, "PATCH")).status, 401);
    assert.equal((await request("/api/account", null, null, buyerToken)).body.user.name, "Updated buyer");
    assert.equal((await request("/api/auth/update-user", { name: "   " }, signedIn.cookie)).status, 400);
    assert.equal((await request("/api/buyer/access", null, null, buyerToken)).status, 200);
    assert.equal((await request("/api/operator/access", null, null, buyerToken)).status, 403);
    assert.equal((await request("/api/admin/access", null, null, buyerToken)).status, 403);

    const assistantPath = "/api/buyer/assistant";
    assert.equal((await request(assistantPath)).status, 401);
    assert.deepEqual((await request(assistantPath, null, null, buyerToken)).body, { success: true, available: true });
    assert.equal((await request("/api/operator/assistant", { question: "Find fruit" }, null, buyerToken)).status, 403);
    assert.equal((await request(assistantPath, { question: " ", role: "admin" }, null, buyerToken)).status, 400);
    assert.equal((await request(assistantPath, { question: "a".repeat(601) }, null, buyerToken)).status, 400);
    const answer = await request(assistantPath, { question: "Find fresh vegetables" }, null, buyerToken);
    assert.equal(answer.status, 200);
    assert.equal(answer.body.answer, "Test response");
    assert.equal(assistantCalls[0].role, "buyer");
    assert.equal(assistantCalls[0].question, "Find fresh vegetables");
    assert.ok(answer.body.recommendations.length <= 1);
    assert.ok(answer.body.recommendations.every(row => row.slug !== "unpublished-invented-slug"));
    assert.equal((await request(assistantPath, { question: "Second question" }, null, buyerToken)).status, 200);
    assert.equal((await request(assistantPath, { question: "Third question" }, null, buyerToken)).status, 200);
    assert.equal((await request(assistantPath, { question: "Fourth question" }, null, buyerToken)).status, 429);
    const parts = buyerToken.split(".");
    parts[2] = (parts[2][0] === "A" ? "B" : "A") + parts[2].slice(1);
    assert.equal((await request("/api/account", null, null, parts.join("."))).status, 401);
    assert.equal((await request("/api/account", null, null, "invalid.token")).status, 401);

    const expired = await auth.api.signJWT({ body: { payload: {
      ...claims, iat: Math.floor(Date.now() / 1000) - 301, exp: Math.floor(Date.now() / 1000) - 1,
    } } });
    assert.equal((await request("/api/account", null, null, expired.token)).status, 401);
    const wrongAudience = await auth.api.signJWT({ body: { payload: { ...claims, aud: "other-api" } } });
    assert.equal((await request("/api/account", null, null, wrongAudience.token)).status, 401);
    const wrongIssuer = await auth.api.signJWT({ body: { payload: { ...claims, iss: "other-issuer" } } });
    assert.equal((await request("/api/account", null, null, wrongIssuer.token)).status, 401);

    const operatorToken = await issueToken(operator.cookie);
    const ownOperator = await request("/api/account", null, null, operatorToken);
    assert.equal(ownOperator.body.user.farmName, "Temporary farm");
    assert.equal(ownOperator.body.user.hasFarmApplication, false);
    const editedFarmName = await request("/api/account", { farmName: "Updated draft farm" }, null, operatorToken, "PATCH");
    assert.equal(editedFarmName.status, 200);
    assert.equal(editedFarmName.body.user.farmName, "Updated draft farm");
    assert.equal((await request("/api/account", { farmName: "Buyer farm" }, null, buyerToken, "PATCH")).status, 400);
    const operatorAnswer = await request("/api/operator/assistant", { question: "Plan a harvest" }, null, operatorToken);
    assert.equal(operatorAnswer.status, 200);
    assert.equal(assistantCalls.at(-1).role, "operator");
    const operatorAccess = await request("/api/operator/access", null, null, operatorToken);
    assert.equal(operatorAccess.status, 200);
    assert.equal(operatorAccess.body.operatorVerified, false);
    assert.ok(!operatorAccess.body.permissions.includes("harvest:manage-own"));
    assert.equal((await request("/api/operator/verified-access", null, null, operatorToken)).status, 403);
    assert.equal((await request("/api/admin/access", null, null, operatorToken)).status, 403);

    // Only the unique test operator is changed to verify fresh claims and the verified-role guard.
    await db.collection("user").updateOne({ email: operatorEmail }, { $set: { operatorVerified: true } });
    assert.equal((await request("/api/operator/access", null, null, operatorToken)).status, 401);
    const verifiedToken = await issueToken(operator.cookie);
    const verifiedAccess = await request("/api/operator/verified-access", null, null, verifiedToken);
    assert.equal(verifiedAccess.status, 200);
    assert.ok(verifiedAccess.body.permissions.includes("harvest:manage-own"));

    // A test account is promoted directly in MongoDB; no public admin registration is added.
    await db.collection("user").updateOne({ email: buyerEmail }, { $set: { role: "admin" } });
    assert.equal((await request("/api/buyer/access", null, null, buyerToken)).status, 401);
    const adminToken = await issueToken(signedIn.cookie);
    const adminAccess = await request("/api/admin/access", null, null, adminToken);
    assert.equal(adminAccess.status, 200);
    assert.ok(adminAccess.body.permissions.includes("crop:manage"));
    assert.equal((await request("/api/buyer/access", null, null, adminToken)).status, 403);

    const logout = await request("/api/auth/sign-out", {}, signedIn.cookie);
    assert.equal(logout.status, 200);
    assert.equal((await request("/api/me", null, signedIn.cookie)).status, 401);
    assert.equal((await request("/api/account", null, null, adminToken)).status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    // Delete only accounts created using the unique test-run email addresses.
    const users = await db.collection("user").find({ email: { $in: [buyerEmail, operatorEmail, rejectedEmail, injectedEmail] } }).toArray();
    const ids = users.flatMap((user) => {
      const id = user._id.toString();
      return ObjectId.isValid(id) ? [id, new ObjectId(id)] : [id];
    });
    if (ids.length) {
      await db.collection("session").deleteMany({ userId: { $in: ids } });
      await db.collection("account").deleteMany({ userId: { $in: ids } });
      await db.collection("user").deleteMany({ _id: { $in: ids } });
    }
    await client.close();
  }
});
