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

test("email registration, role restrictions, login, session and logout", {
  skip: process.env.RUN_AUTH_INTEGRATION_TESTS !== "1",
}, async () => {
  const config = readConfig();
  const { client, db } = await connectDatabase(config);
  const auth = createAuth({ client, db, config });
  const app = createApp({ auth, trustedOrigins: config.trustedOrigins });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const suffix = randomUUID();
  const buyerEmail = "krishi-test-buyer-" + suffix + "@example.com";
  const operatorEmail = "krishi-test-operator-" + suffix + "@example.com";
  const rejectedEmail = "krishi-test-invalid-" + suffix + "@example.com";
  const injectedEmail = "krishi-test-injected-" + suffix + "@example.com";
  const password = "Test!" + randomUUID();

  async function request(path, body, cookie) {
    const headers = { Origin: config.clientUrl };
    if (body) headers["Content-Type"] = "application/json";
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return {
      status: response.status,
      body: await response.json(),
      cookie: response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; "),
    };
  }

  try {
    const buyer = await request("/api/auth/sign-up/email", {
      name: "Temporary buyer", email: buyerEmail, password, requestedRole: "buyer",
    });
    assert.equal(buyer.status, 200, JSON.stringify(buyer.body));
    assert.equal(buyer.body.user.role, "buyer");
    assert.ok(buyer.cookie);

    const operator = await request("/api/auth/sign-up/email", {
      name: "Temporary operator", email: operatorEmail, password, requestedRole: "operator",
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

    const logout = await request("/api/auth/sign-out", {}, signedIn.cookie);
    assert.equal(logout.status, 200);
    assert.equal((await request("/api/me", null, signedIn.cookie)).status, 401);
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
