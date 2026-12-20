import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { jwt } from "better-auth/plugins";
import { JWT_AUDIENCE, JWT_ISSUER, JWT_LIFETIME_SECONDS, JWT_TOKEN_USE } from "./jwt.js";

export function createAuth({ client, db, config }) {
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
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: true,
    },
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
    advanced: { trustedProxyHeaders: config.trustProxy, ipAddress: { ipAddressHeaders: ["x-krishi-client-ip"] } },
    user: {
      additionalFields: {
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
          before: async (user) => ({
            data: {
              ...user,
              role: user.requestedRole === "operator" ? "operator" : "buyer",
              operatorVerified: false,
            },
          }),
        },
      },
    },
  });
}
