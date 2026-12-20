# KrishiHaat Server

Express API with MongoDB Atlas and Better Auth email/password authentication.

## Local setup

1. Run `npm ci`.
2. Create an ignored `.env` from `.env.example` if one does not already exist. Set `MONGODB_URI` to the database connection string and `BETTER_AUTH_SECRET` to a random secret of at least 32 characters. Use the `krishihaat` database and a database user with read/write access limited to it.
3. Set `CLIENT_URL` and, if needed, `CLIENT_ORIGINS` to your frontend's exact allowed origins. Only enable `AUTH_TRUST_PROXY` behind a trusted local proxy.
4. Run `npm run dev`.

The server connects to MongoDB before listening. For local development, Next.js proxies the API on port 5000. Deployment should set production HTTPS URLs and environment variables.

## Authentication routes

- `POST /api/auth/sign-up/email` — email/password registration; `requestedRole` can be `buyer` or `operator`.
- `POST /api/auth/sign-in/email` — email/password login.
- `GET /api/auth/get-session` — current Better Auth session.
- `POST /api/auth/sign-out` — clear the current session.
- `GET /api/me` — authenticated user, or HTTP 401.
- `GET /api/health` — API health.

The server controls the stored role. New operator accounts start with verification pending; administrator roles cannot be selected during public registration. Better Auth manages password hashing and session cookies. Email ownership verification, JWT authorization and the business API endpoints are planned for later phases.

## Tests

`npm test` runs the local health test. To exercise authentication against the configured MongoDB database, set `RUN_AUTH_INTEGRATION_TESTS=1` before running the tests. The integration test creates uniquely named temporary accounts and removes only its own records.
