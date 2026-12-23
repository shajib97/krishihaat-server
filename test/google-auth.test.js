import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readGoogleConfig, readConfig, ConfigurationError } from "../src/config/env.js";
import { createApp } from "../src/app.js";
import { createAuth } from "../src/config/auth.js";
import { connectDatabase } from "../src/config/database.js";

test("Google OAuth configuration requires both server credentials", () => {
  assert.equal(readGoogleConfig({}), null);
  assert.throws(() => readGoogleConfig({ GOOGLE_CLIENT_ID: "example" }), ConfigurationError);
  assert.throws(() => readGoogleConfig({ GOOGLE_CLIENT_SECRET: "example" }), ConfigurationError);
  assert.deepEqual(readGoogleConfig({ GOOGLE_CLIENT_ID: "example", GOOGLE_CLIENT_SECRET: "secret" }), {
    clientId: "example", clientSecret: "secret",
  });
});

test("Google OAuth initiates only with a trusted frontend callback", {
  skip: process.env.RUN_GOOGLE_INTEGRATION_TESTS !== "1",
}, async () => {
  const configured = readConfig();
  const config = { ...configured, trustProxy: true, google: {
    clientId: "test-id.apps.googleusercontent.com", clientSecret: "test-secret",
  }, email: { ...configured.email, requireVerification: false } };
  const { client, db } = await connectDatabase(config);
  const auth = createAuth({ client, db, config, sendEmail: null });
  const server = createApp({ auth, authDb: db, googleEnabled: true, trustedOrigins: config.trustedOrigins, trustProxy: true }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const origin = new URL(config.clientUrl);
  const headers = { "Content-Type": "application/json", Origin: origin.origin,
    "X-Forwarded-Host": origin.host, "X-Forwarded-Proto": origin.protocol.slice(0, -1) };
  try {
    const options = await fetch(base + "/api/auth/options");
    assert.deepEqual(await options.json(), { success: true, google: true });
    const response = await fetch(base + "/api/auth/sign-in/social", { method: "POST", headers, redirect: "manual",
      body: JSON.stringify({ provider: "google", callbackURL: origin.origin + "/login", disableRedirect: true }) });
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    const url = new URL(data.url);
    assert.equal(url.hostname, "accounts.google.com");
    assert.equal(url.searchParams.get("redirect_uri"), origin.origin + "/api/auth/callback/google");
    assert.ok(url.searchParams.get("state"));
    const denied = await fetch(base + "/api/auth/sign-in/social", { method: "POST", headers, redirect: "manual",
      body: JSON.stringify({ provider: "google", callbackURL: "https://untrusted.example/login", disableRedirect: true }) });
    assert.ok(denied.status >= 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await client.close();
  }
});
