import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { ObjectId } from "mongodb";
import { createApp } from "../src/app.js";
import { createAuth } from "../src/config/auth.js";
import { connectDatabase } from "../src/config/database.js";
import { readConfig } from "../src/config/env.js";

test("email ownership, verified email change, and one-time password recovery", {
  skip: process.env.RUN_AUTH_INTEGRATION_TESTS !== "1",
}, async () => {
  const configured = readConfig();
  const config = { ...configured, email: { ...configured.email, requireVerification: true } };
  const { client, db } = await connectDatabase(config);
  const messages = [];
  const auth = createAuth({ client, db, config, sendEmail: async (message) => { messages.push(message); } });
  const app = createApp({ auth, db, trustedOrigins: config.trustedOrigins });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const suffix = randomUUID();
  const email = "krishi-account-" + suffix + "@example.com";
  const changedEmail = "krishi-changed-" + suffix + "@example.com";
  const missingEmail = "krishi-missing-" + suffix + "@example.com";
  const password = "Test!" + randomUUID();
  const newPassword = "New!" + randomUUID();
  const resetIdentifiers = [];

  async function request(path, body, cookie, token) {
    const headers = { Origin: config.clientUrl };
    if (body) headers["Content-Type"] = "application/json";
    if (cookie) headers.Cookie = cookie;
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers,
      redirect: "manual",
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const redirect = response.headers.get("location");
    const data = redirect ? null : await response.json();
    return {
      status: response.status,
      data,
      redirect,
      cookie: response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; "),
    };
  }

  function latestLink(recipient, subject) {
    const message = messages.findLast((item) => item.to === recipient && item.subject === subject);
    assert.ok(message, "Expected an email captured by the test sender");
    return new URL(message.text.match(/https?:\/\/[^\s]+/)[0]);
  }

  async function openLink(link, cookie) {
    return request(link.pathname + link.search, null, cookie);
  }

  try {
    const signup = await request("/api/auth/sign-up/email", {
      name: "Temporary account", email, password, requestedRole: "buyer",
    });
    assert.equal(signup.status, 200);
    assert.equal(signup.data.user.emailVerified, false);
    assert.equal(signup.data.token, null);
    const unverified = await request("/api/auth/sign-in/email", { email, password });
    assert.equal(unverified.status, 403);
    const resent = await request("/api/auth/send-verification-email", { email, callbackURL: "/" });
    assert.equal(resent.status, 200);

    const verification = latestLink(email, "Confirm your KrishiHaat email");
    assert.equal(verification.origin, config.email.publicUrl);
    const invalid = new URL(verification);
    invalid.searchParams.set("token", "invalid");
    const invalidResult = await openLink(invalid);
    assert.ok(invalidResult.redirect?.includes("error="));
    const verified = await openLink(verification);
    assert.equal(verified.status, 302);
    let login = await request("/api/auth/sign-in/email", { email, password });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.emailVerified, true);

    const issued = await request("/api/auth/token", null, login.cookie);
    assert.equal(issued.status, 200);
    const bearer = issued.data.token;
    assert.equal((await request("/api/account", null, null, bearer)).data.user.emailVerified, true);

    const change = await request("/api/auth/change-email", { newEmail: changedEmail, callbackURL: "/" }, login.cookie);
    assert.equal(change.status, 200);
    const confirm = await openLink(latestLink(email, "Confirm your KrishiHaat email change"), login.cookie);
    assert.equal(confirm.status, 302);
    const changed = await openLink(latestLink(changedEmail, "Confirm your KrishiHaat email"), login.cookie);
    assert.equal(changed.status, 302);
    login = await request("/api/auth/sign-in/email", { email: changedEmail, password });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.emailVerified, true);

    const unknown = await request("/api/auth/request-password-reset", { email: missingEmail, redirectTo: "/reset-password" });
    const reset = await request("/api/auth/request-password-reset", { email: changedEmail, redirectTo: "/reset-password" });
    assert.equal(unknown.status, 200);
    assert.equal(reset.status, 200);
    assert.deepEqual(unknown.data, reset.data);
    assert.equal(messages.some((item) => item.to === missingEmail), false);

    const resetLink = latestLink(changedEmail, "Reset your KrishiHaat password");
    const token = resetLink.pathname.split("/").pop();
    resetIdentifiers.push("reset-password:" + token);
    const redirect = await openLink(resetLink);
    assert.equal(redirect.status, 302);
    assert.equal(new URL(redirect.redirect, config.clientUrl).searchParams.get("token"), token);
    assert.equal((await request("/api/auth/reset-password", { token, newPassword })).status, 200);
    assert.ok((await request("/api/auth/reset-password", { token, newPassword })).status >= 400);
    assert.equal((await request("/api/account", null, null, bearer)).status, 401);
    assert.equal((await request("/api/auth/token", null, login.cookie)).status, 401);
    // The preceding sign-in checks use the real per-path rate limiter; let their window expire.
    await delay(10100);
    assert.equal((await request("/api/auth/sign-in/email", { email: changedEmail, password })).status, 401);
    assert.equal((await request("/api/auth/sign-in/email", { email: changedEmail, password: newPassword })).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    // Capture any reset identifiers generated before a failed assertion.
    for (const message of messages.filter((item) => item.subject === "Reset your KrishiHaat password")) {
      const link = new URL(message.text.match(/https?:\/\/[^\s]+/)[0]);
      resetIdentifiers.push("reset-password:" + link.pathname.split("/").pop());
    }
    if (resetIdentifiers.length) {
      await db.collection("verification").deleteMany({ identifier: { $in: resetIdentifiers } });
    }
    const users = await db.collection("user").find({ email: { $in: [email, changedEmail] } }).toArray();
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
