import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { jwt } from "better-auth/plugins";
import { APIError } from "better-auth/api";
import { JWT_AUDIENCE, JWT_ISSUER, JWT_LIFETIME_SECONDS, JWT_TOKEN_USE } from "./jwt.js";
import { createAuthEmailCallbacks, createEmailSender } from "./email.js";
import { AppError } from "../utils/AppError.js";
import { district, phone, text } from "../utils/validate.js";
import { displayName, profileImage } from "../modules/user/user.service.js";

function asAuthError(fn) {
  try {
    return fn();
  } catch (error) {
    if (error instanceof AppError) throw new APIError("BAD_REQUEST", { message: error.message });
    throw error;
  }
}

function validatedName(value) {
  return asAuthError(() => displayName(value));
}

// Profile fields sent at register (or by BetterAuth's own update-user call).
function validatedProfile(user) {
  return asAuthError(() => {
    const result = {};
    if (Object.hasOwn(user, "phone")) result.phone = phone(user.phone, { required: false }) ?? null;
    if (Object.hasOwn(user, "district")) result.district = district(user.district, "District", { required: false }) ?? null;
    if (Object.hasOwn(user, "farmName")) result.farmName = text(user.farmName, "Farm name", { max: 160, required: false }) ?? null;
    if (Object.hasOwn(user, "image")) result.image = profileImage(user.image ?? null);
    return result;
  });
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
      minPasswordLength: 6,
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
            email: user.email,
            role: user.role,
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
        // Register form's Account Type. Only "operator" is honoured; anything else saves 'user'.
        accountType: { type: "string", required: false },
        role: {
          type: ["user", "operator", "admin"],
          required: true,
          defaultValue: "user",
          input: false,
        },
        isVerified: {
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
          before: async (user, context) => {
            // Admin can never be chosen. Google sign-ups are always 'user'.
            const { accountType, ...rest } = user;
            const role = context?.path === "/sign-up/email" && accountType === "operator" ? "operator" : "user";
            const profile = validatedProfile(rest);
            if (role === "operator" && !profile.farmName) {
              throw new APIError("BAD_REQUEST", { message: "Farm / Group Name is required for operators." });
            }
            return {
              data: {
                ...rest,
                name: validatedName(rest.name),
                ...profile,
                ...(role === "operator" ? {} : { farmName: null }),
                role,
                isVerified: false,
              },
            };
          },
        },
        update: {
          before: async (user) => {
            // Role, verification and account type are never changed through BetterAuth.
            const { role: _role, isVerified: _verified, accountType: _type, ...rest } = user;
            return { data: { ...rest, ...validatedProfile(rest), ...(rest.name === undefined ? {} : { name: validatedName(rest.name) }) } };
          },
        },
      },
    },
  });
}
