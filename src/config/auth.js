import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { jwt } from "better-auth/plugins";
import { APIError } from "better-auth/api";
import { JWT_AUDIENCE, JWT_ISSUER, JWT_LIFETIME_SECONDS, JWT_TOKEN_USE } from "./jwt.js";
import { createAuthEmailCallbacks, createEmailSender } from "./email.js";
import { normalizeProfileFields, normalizeProfileImage, ProfileInputError } from "../modules/account/profile.js";
import { normalizeDisplayName } from "../modules/account/account.js";

function validatedName(value) {
  const name = normalizeDisplayName(value);
  if (!name) throw new APIError("BAD_REQUEST", { message: "Enter a valid name of up to 100 characters." });
  return name;
}

function validatedProfile(user) {
  try {
    return { ...normalizeProfileFields(user), ...(Object.hasOwn(user, "image") ? { image: normalizeProfileImage(user.image ?? null) } : {}) };
  } catch (error) {
    if (error instanceof ProfileInputError) throw new APIError("BAD_REQUEST", { message: error.message });
    throw error;
  }
}
export function createAuth({ client, db, config, sendEmail = createEmailSender(config.email) }) {
  const email = sendEmail ? createAuthEmailCallbacks(sendEmail, config.email?.publicUrl || config.clientUrl) : null;
  const allowedHosts = [
    ...config.trustedOrigins.map((origin) => new URL(origin).host),
    "localhost:" + config.port,
    "127.0.0.1:" + config.port,
  ];

  return betterAuth({
    appName: "KrishiHaat",
    secret: config.authSecret,
    baseURL: {
      allowedHosts,
      fallback: config.clientUrl,
      protocol: "auto",
    },
    basePath: "/api/auth",
    trustedOrigins: config.trustedOrigins,
    database: mongodbAdapter(db, config.transactions ? { client } : {}),
    ...(config.google ? {
      socialProviders: { google: { clientId: config.google.clientId, clientSecret: config.google.clientSecret } },
    } : {}),
    account: {
      accountLinking: {
        enabled: true,
        disableImplicitLinking: true,
        allowDifferentEmails: false,
        updateUserInfoOnLink: false,
      },
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: true,
      requireEmailVerification: config.email?.requireVerification === true,
      ...(email ? { sendResetPassword: email.sendResetPassword } : {}),
      resetPasswordTokenExpiresIn: 30 * 60,
      revokeSessionsOnPasswordReset: true,
    },
    ...(email ? {
      emailVerification: {
        sendVerificationEmail: email.sendVerificationEmail,
        sendOnSignUp: true,
        sendOnSignIn: config.email?.requireVerification === true,
        expiresIn: 60 * 60,
        autoSignInAfterVerification: false,
      },
    } : {}),
    plugins: [
      jwt({
        disableSettingJwtHeader: true,
        jwks: {
          keyPairConfig: { alg: "EdDSA", crv: "Ed25519" },
          rotationInterval: 30 * 24 * 60 * 60,
          gracePeriod: 24 * 60 * 60,
        },
        jwt: {
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
          expirationTime: JWT_LIFETIME_SECONDS + "s",
          definePayload: ({ user, session }) => ({
            tokenUse: JWT_TOKEN_USE,
            sid: session.id,
            role: user.role,
            operatorVerified: user.operatorVerified === true,
          }),
        },
      }),
    ],
    rateLimit: { enabled: true },
    advanced: {
      trustedProxyHeaders: config.trustProxy,
      ipAddress: { ipAddressHeaders: ["x-krishi-client-ip"] },
      backgroundTasks: {
        handler: (task) => {
          void task.catch(() => console.error("An authentication background task failed."));
        },
      },
    },
    user: {
      ...(email ? {
        changeEmail: {
          enabled: true,
          updateEmailWithoutVerification: false,
          sendChangeEmailConfirmation: email.sendChangeEmailConfirmation,
        },
      } : {}),
      additionalFields: {
        phone: { type: "string", required: false },
        district: { type: "string", required: false },
        address: { type: "string", required: false, input: false },
        farmName: { type: "string", required: false },
        requestedRole: {
          type: ["buyer", "operator"],
          required: false,
          defaultValue: "buyer",
        },
        role: {
          type: ["buyer", "operator", "admin"],
          required: true,
          defaultValue: "buyer",
          input: false,
        },
        operatorVerified: {
          type: "boolean",
          required: true,
          defaultValue: false,
          input: false,
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user, context) => ({
            data: {
              ...user,
              name: validatedName(user.name),
              ...validatedProfile(user),
              requestedRole: context?.path === "/sign-up/email" && user.requestedRole === "operator" ? "operator" : "buyer",
              role: context?.path === "/sign-up/email" && user.requestedRole === "operator" ? "operator" : "buyer",
              operatorVerified: false,
            },
          }),
        },
        update: {
          before: async (user) => {
            return { data: { ...user, ...validatedProfile(user), ...(user.name === undefined ? {} : { name: validatedName(user.name) }) } };
          },
        },
      },
    },
  });
}
