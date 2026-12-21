import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { createAuth } from "../src/config/auth.js";
import { connectDatabase } from "../src/config/database.js";
import { COLLECTIONS } from "../src/config/domain-models.js";
import { readConfig } from "../src/config/env.js";
import { databaseIds } from "../src/modules/account/account.js";

test("operator applications, admin reviews and verification JWT claims stay synchronized", {
  skip: process.env.RUN_OPERATOR_INTEGRATION_TESTS !== "1",
}, async () => {
  const configured = readConfig();
  const config = { ...configured, email: { ...configured.email, requireVerification: false } };
  const { client, db } = await connectDatabase(config);
  const auth = createAuth({ client, db, config, sendEmail: null });
  const server = createApp({ auth, db, trustedOrigins: config.trustedOrigins }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const suffix = randomUUID();
  const adminEmail = "krishi-operator-admin-" + suffix + "@example.com";
  const applicantEmail = "krishi-applicant-" + suffix + "@example.com";
  const otherEmail = "krishi-other-operator-" + suffix + "@example.com";
  const emails = [adminEmail, applicantEmail, otherEmail];
  const password = "Test!" + randomUUID();
  const own = "/api/operator/application";
  const adminPath = "/api/admin/operators";

  async function request(path, { method = "GET", body, cookie, token } = {}) {
    const headers = { Origin: config.clientUrl };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (cookie) headers.Cookie = cookie;
    if (token) headers.Authorization = "Bearer " + token;
    const result = await fetch(base + path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return {
      status: result.status,
      body: await result.json(),
      cookie: result.headers.getSetCookie().map((value) => value.split(";")[0]).join("; "),
    };
  }

  async function register(email, requestedRole) {
    const result = await request("/api/auth/sign-up/email", {
      method: "POST",
      body: { name: "Temporary operator test", email, password, requestedRole },
    });
    assert.equal(result.status, 200);
    return result;
  }

  async function tokenFor(cookie) {
    const result = await request("/api/auth/token", { cookie });
    assert.equal(result.status, 200);
    return result.body.token;
  }

  try {
    const buyer = await register(adminEmail, "buyer");
    const buyerToken = await tokenFor(buyer.cookie);
    const applicant = await register(applicantEmail, "operator");
    const applicantId = applicant.body.user.id;
    let applicantToken = await tokenFor(applicant.cookie);
    const other = await register(otherEmail, "operator");
    const otherToken = await tokenFor(other.cookie);

    assert.equal((await request(own)).status, 401);
    assert.equal((await request(own, { token: buyerToken })).status, 403);
    assert.equal((await request(adminPath, { token: applicantToken })).status, 403);
    assert.equal((await request(own, { token: applicantToken })).body.application, null);

    // Promote only the uniquely named test account to administrator.
    await db.collection("user").updateOne({ email: adminEmail }, { $set: { role: "admin" } });
    const adminToken = await tokenFor(buyer.cookie);
    const admin = (path, options = {}) => request(path, { ...options, token: adminToken });
    const operator = (path, options = {}) => request(path, { ...options, token: applicantToken });

    const payload = {
      farmName: "Temporary farm " + suffix,
      district: "Bogura",
      contactPhone: "+8801712345678",
      address: "Temporary address",
      description: "Temporary application.",
    };
    assert.equal((await operator(own, { method: "POST", body: { ...payload, status: "verified" } })).status, 400);
    assert.equal((await operator(own, { method: "POST", body: { ...payload, userId: other.body.user.id } })).status, 400);
    assert.equal((await operator(own, { method: "POST", body: { ...payload, contactPhone: "invalid" } })).status, 400);
    const submitted = await operator(own, { method: "POST", body: payload });
    assert.equal(submitted.status, 201);
    let application = submitted.body.application;
    assert.equal(application.userId, applicantId);
    assert.equal(application.status, "pending");
    const linkedAccount = await operator("/api/account");
    assert.equal(linkedAccount.body.user.farmName, application.farmName);
    assert.equal(linkedAccount.body.user.hasFarmApplication, true);
    assert.equal((await operator("/api/account", { method: "PATCH", body: { farmName: "Unreviewed name" } })).status, 409);
    const detail = adminPath + "/" + application.id;
    assert.equal((await operator(own, { method: "POST", body: payload })).status, 409);
    assert.equal((await request(own, { token: otherToken })).body.application, null);

    const usersPath = "/api/admin/users";
    assert.equal((await request(usersPath)).status, 401);
    assert.equal((await request(usersPath, { token: applicantToken })).status, 403);
    assert.equal((await admin(usersPath + "?role=invalid")).status, 400);
    assert.equal((await admin(usersPath + "?page=-1")).status, 400);
    assert.equal((await admin(usersPath + "?q=a&q=b")).status, 400);
    const accounts = await admin(usersPath + "?role=operator&q=" + encodeURIComponent(suffix));
    assert.equal(accounts.status, 200);
    assert.equal(accounts.body.pagination.total, 2);
    assert.ok(accounts.body.users.every(user => user.role === "operator" && !("password" in user) && !("token" in user)));
    const directoryApplicant = accounts.body.users.find(user => user.id === applicantId);
    assert.equal(directoryApplicant.district, "Bogura");
    assert.equal(directoryApplicant.application.id, application.id);
    assert.equal(directoryApplicant.application.status, "pending");
    assert.equal(directoryApplicant.operatorVerified, false);
    assert.equal(accounts.body.users.find(user => user.id === other.body.user.id).application, null);
    assert.equal((await admin(usersPath + "?role=admin&q=" + encodeURIComponent(suffix))).body.pagination.total, 1);
    const listing = await admin(adminPath + "?q=" + encodeURIComponent(applicantEmail) + "&status=pending&district=Bogura");
    assert.equal(listing.status, 200);
    assert.equal(listing.body.pagination.total, 1);
    assert.equal(listing.body.applications[0].account.email, applicantEmail);
    assert.equal(listing.body.applications[0].id, application.id);
    assert.equal((await admin(detail)).body.application.account.operatorVerified, false);

    const edited = await operator(own, { method: "PATCH", body: { description: "Edited farm details", contactPhone: null } });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.application.contactPhone, null);
    assert.equal((await admin(detail + "/review", { method: "PATCH", body: {
      status: "verified", expectedUpdatedAt: application.updatedAt,
    } })).status, 409);
    application = edited.body.application;

    assert.equal((await admin(detail + "/review", { method: "PATCH", body: {
      status: "rejected", expectedUpdatedAt: application.updatedAt,
    } })).status, 400);
    const rejected = await admin(detail + "/review", { method: "PATCH", body: {
      status: "rejected", expectedUpdatedAt: application.updatedAt, reviewNote: "Please provide more farm information.",
    } });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.application.account.operatorVerified, false);
    assert.equal((await operator(own)).body.application.reviewNote, "Please provide more farm information.");

    const resubmitted = await operator(own, { method: "PATCH", body: { description: "Updated farm information." } });
    assert.equal(resubmitted.status, 200);
    application = resubmitted.body.application;
    assert.equal(application.status, "pending");
    assert.equal(application.reviewNote, null);
    const verified = await admin(detail + "/review", { method: "PATCH", body: {
      status: "verified", expectedUpdatedAt: application.updatedAt,
    } });
    assert.equal(verified.status, 200);
    application = verified.body.application;
    assert.equal(application.account.operatorVerified, true);
    const verifiedAccount = (await admin(usersPath + "?q=" + encodeURIComponent(applicantEmail))).body.users[0];
    assert.equal(verifiedAccount.operatorVerified, true);
    assert.equal(verifiedAccount.application.status, "verified");
    assert.equal((await operator("/api/operator/verified-access")).status, 401);
    applicantToken = await tokenFor(applicant.cookie);
    assert.equal((await operator("/api/operator/verified-access")).status, 200);
    assert.equal((await operator(own, { method: "PATCH", body: { farmName: "Unreviewed different farm" } })).status, 409);

    const reopened = await admin(detail + "/review", { method: "PATCH", body: {
      status: "pending", expectedUpdatedAt: application.updatedAt, reviewNote: "Recheck farm address.",
    } });
    assert.equal(reopened.status, 200);
    assert.equal(reopened.body.application.account.operatorVerified, false);
    const reopenedAccount = (await admin(usersPath + "?q=" + encodeURIComponent(applicantEmail))).body.users[0];
    assert.equal(reopenedAccount.operatorVerified, false);
    assert.equal(reopenedAccount.application.status, "pending");
    assert.equal((await operator("/api/operator/verified-access")).status, 401);
    applicantToken = await tokenFor(applicant.cookie);
    assert.equal((await operator("/api/operator/verified-access")).status, 403);

    const changed = await operator(own, { method: "PATCH", body: { address: "Revised farm address" } });
    assert.equal(changed.status, 200);
    const expectedUpdatedAt = changed.body.application.updatedAt;
    const reviews = await Promise.all([
      admin(detail + "/review", { method: "PATCH", body: { status: "verified", expectedUpdatedAt } }),
      admin(detail + "/review", { method: "PATCH", body: { status: "rejected", expectedUpdatedAt, reviewNote: "More details required." } }),
    ]);
    assert.deepEqual(reviews.map((result) => result.status).sort(), [200, 409]);
    const current = (await admin(detail)).body.application;
    assert.equal(current.account.operatorVerified, current.status === "verified");

    // A role change on the linked account must prevent any partial review update.
    await db.collection("user").updateOne({ email: applicantEmail }, { $set: { role: "buyer" } });
    const invalidReview = await admin(detail + "/review", { method: "PATCH", body: {
      status: "pending", expectedUpdatedAt: current.updatedAt, reviewNote: "Test conflict.",
    } });
    assert.equal(invalidReview.status, 409);
    const stored = await db.collection(COLLECTIONS.operators).findOne({ userId: applicantId });
    assert.equal(stored.status, current.status);
    assert.equal(stored.updatedAt.toISOString(), current.updatedAt);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    try {
      const users = await db.collection("user").find({ email: { $in: emails } }).toArray();
      const userIds = users.map((user) => user._id.toString());
      const ids = userIds.flatMap(databaseIds);
      if (ids.length) {
        await db.collection(COLLECTIONS.operators).deleteMany({ userId: { $in: userIds } });
        await db.collection("session").deleteMany({ userId: { $in: ids } });
        await db.collection("account").deleteMany({ userId: { $in: ids } });
        await db.collection("user").deleteMany({ _id: { $in: ids } });
      }
    } finally {
      await client.close();
    }
  }
});
