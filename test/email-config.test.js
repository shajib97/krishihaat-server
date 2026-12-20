import test from "node:test";
import assert from "node:assert/strict";
import { readConfig, ConfigurationError } from "../src/config/env.js";
import { createAuthEmailCallbacks, createEmailSender } from "../src/config/email.js";

const baseEnv = {
  MONGODB_URI: "mongodb://localhost/test",
  BETTER_AUTH_SECRET: "configuration-test-secret-that-is-not-used",
};

test("email delivery is optional and unsafe incomplete configurations are rejected", () => {
  const disabled = readConfig(baseEnv);
  assert.equal(disabled.email.smtp, null);
  assert.equal(createEmailSender(disabled.email), null);
  assert.throws(() => readConfig({ ...baseEnv, AUTH_REQUIRE_EMAIL_VERIFICATION: "true" }), ConfigurationError);
  assert.throws(() => readConfig({ ...baseEnv, SMTP_HOST: "smtp.example.com" }), ConfigurationError);
  assert.throws(() => readConfig({ ...baseEnv, AUTH_PUBLIC_URL: "https://untrusted.example.com" }), ConfigurationError);
  const config = readConfig({ ...baseEnv, SMTP_HOST: "smtp.example.com", SMTP_PORT: "465", EMAIL_FROM: "no-reply@example.com" });
  assert.equal(config.email.smtp.port, 465);
  assert.equal(config.email.smtp.secure, true);
  assert.equal(config.email.requireVerification, false);
});

test("email links use the configured public origin and preserve verification tokens", async () => {
  const messages = [];
  const mail = createAuthEmailCallbacks(async (message) => { messages.push(message); }, "https://market.example.com");
  const user = { email: "buyer@example.com" };
  await mail.sendVerificationEmail({ user, url: "http://localhost:5000/api/auth/verify-email?token=example" });
  await mail.sendResetPassword({ user, url: "http://localhost:5000/api/auth/reset-password/example?callbackURL=" });
  await mail.sendChangeEmailConfirmation({ user, url: "http://localhost:5000/api/auth/verify-email?token=change" });
  assert.ok(messages.every((message) => message.to === user.email));
  assert.match(messages[0].text, /https:\/\/market\.example\.com\/api\/auth\/verify-email\?token=example/);
  const resetLink = new URL(messages[1].text.match(/https?:\/\/[^\s]+/)[0]);
  assert.equal(resetLink.origin, "https://market.example.com");
  assert.equal(resetLink.searchParams.get("callbackURL"), "/reset-password");
  assert.match(messages[2].text, /token=change/);
});
