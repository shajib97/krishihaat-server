# KrishiHaat Server

Express API with MongoDB Atlas, Better Auth email/password authentication, JWT access tokens, and role authorization.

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
- `GET /api/me` — current session user, or HTTP 401.
- `GET /api/auth/token` — exchange a valid session for a five-minute JWT.
- `GET /api/auth/jwks` — public signing keys.
- `GET /api/account` — current JWT-authenticated account.
- `GET /api/health` — API health.

The server controls the stored role. New operator accounts start with verification pending; administrator roles cannot be selected during public registration. Better Auth manages password hashing and session cookies. Email ownership verification and the business API endpoints are planned for later phases.

## JWT and role access

Protected API requests use the HTTP header `Authorization: Bearer <token>`. Better Auth signs a five-minute JWT using its MongoDB-backed encrypted signing keys. The API verifies the signature, issuer, audience, expiry, active session and current account role. Tokens are invalid immediately after logout, session removal or a change in role/verification.

- `GET /api/buyer/access` — buyers only.
- `GET /api/operator/access` — farm operators only.
- `GET /api/operator/verified-access` — verified farm operators only.
- `GET /api/admin/access` — administrators only.

A missing, invalid, expired, revoked or stale token returns HTTP 401. A valid token without the required role or operator verification returns HTTP 403. The route groups in `src/modules/access/access.routes.js` share reusable authorization middleware so later crop, harvest and order routes can inherit the appropriate guard.

These endpoints report account permissions. Business actions are implemented in the following phases; administrator accounts remain server-provisioned.

## Tests

`npm test` runs the local health test. To exercise authentication against the configured MongoDB database, set `RUN_AUTH_INTEGRATION_TESTS=1` before running the tests. The integration test creates uniquely named temporary accounts and removes only its own records.
