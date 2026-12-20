import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";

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
