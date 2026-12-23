# KrishiHaat Server

Express 5 API with Mongoose, BetterAuth (email/password, Google, email verification, JWT plugin), SSLCommerz sandbox payments and Gemini.

**Live site:** https://krishihaat-client-psi.vercel.app · **Live API:** https://krishihaat-server-kappa.vercel.app (both on Vercel)

## Local setup

1. `npm ci`
2. Copy `.env.example` to `.env` and fill in `MONGODB_URI`, `BETTER_AUTH_SECRET` (32+ random characters), `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD` and `GEMINI_API_KEY`. Google OAuth and SMTP are optional.
3. Set `CLIENT_URL` (and `CLIENT_ORIGINS` if there is more than one frontend origin) for CORS, and `SERVER_URL` to this API's public URL (SSLCommerz callbacks go there).
4. `npm run seed` resets the demo data, then `npm run dev`.

## Demo accounts

All demo accounts are created by `npm run seed` in `krishihaat-server`.

| Role | Email | Password |
| --- | --- | --- |
| **Admin** | `admin@krishihaat.com` | `Admin@1234` |
| **Admin** | `admin2@krishihaat.com` | `Admin2@1234` |
| Operator (verified) | `rangan-farm@krishihaat.example.com` | `Farm@1234` |
| Operator (verified) | `demo-farm@krishihaat.example.com` | `Farm@1234` |
| Operator (waiting for verification) | `pending-farm@krishihaat.example.com` | `Farm@1234` |
| User | `buyer@krishihaat.example.com` | `Buyer@1234` |
| User | `buyer2@krishihaat.example.com` | `Buyer@1234` |

The seed rebuilds the 5 domain collections with 10 crops (one inactive), 12 batches (open, sold out, dispatched, delivered and cancelled), paid orders with VALID payment records, failed and cancelled payment attempts, and reviews on delivered orders.

## Deploying on Vercel

`api/index.js` is the Vercel function: `vercel.json` sends every path to it, and it builds the Express app once per warm instance (see `src/bootstrap.js`, shared with `src/server.js`). Set the same keys as `.env` in the Vercel project, plus `CLIENT_URL` and `AUTH_PUBLIC_URL` (the live client) and `SERVER_URL` (this API's live URL, used for the SSLCommerz callbacks). MongoDB Atlas must allow connections from anywhere (`0.0.0.0/0`), because Vercel has no fixed IPs. Run `npm run seed` once against the production database to create the indexes and demo data.

## Structure

```
src/
  app.js, server.js
  config/        auth.js (BetterAuth), database.js (native client for BetterAuth + mongoose), env.js, email.js, jwt.js
  middlewares/   verifyToken.js, verifyRole.js (verifyUser, verifyOperator, verifyVerifiedOperator, verifyAdmin), errorHandler.js
  modules/
    user/     user.model.js, user.service.js, user.controller.js, user.route.js
    crop/     crop.model.js, crop.service.js, crop.controller.js, crop.route.js
    batch/    batch.model.js, batch.service.js, batch.controller.js, batch.route.js
    order/    order.model.js, order.service.js, order.controller.js, order.route.js
    payment/  payment.model.js, payment.service.js, payment.controller.js, payment.route.js, sslcommerz.js
    stats/    stats.service.js, stats.controller.js, stats.route.js
    ai/       gemini.js, ai.service.js, ai.controller.js, ai.route.js
  utils/         AppError.js, validate.js, districts.js
```

Collections: `user` (BetterAuth users, with `role`: user / operator / admin and `isVerified`), `crops`, `batches`, `orders`, `payments`.

## Auth

The client signs in through BetterAuth (`/api/auth/*`) and sends a short-lived JWT as `Authorization: Bearer`. `verifyToken` checks the signature, expiry and that the session still exists; the role middlewares load the user by the token's email and check `role` (and `isVerified` for creating or editing batches). Registration accepts `accountType: "operator"`; anything else becomes `user`, and admin can never be chosen. Google sign-ups are always `user`.

## Payments

See the payment flow in the root README. Stock (`availableKg`) changes only in `payment.service.js` after SSLCommerz validates the payment, using an atomic `findOneAndUpdate` with `availableKg: { $gte: quantityKg }`, so two buyers paying for the last kg at the same time cannot oversell. A duplicate success/IPN callback is ignored through a unique index on VALID payment `tranId`s.

## Tests

`npm test` runs unit and HTTP tests (order rules, totals, SSLCommerz validation matching, input validation, 401 on protected routes, Gemini response parsing, email and Google config). The Google OAuth integration test is skipped unless `RUN_GOOGLE_INTEGRATION_TESTS=1`.
