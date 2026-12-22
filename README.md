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

The server controls the stored role. New operator accounts start with verification pending; administrator roles cannot be selected during public registration. Better Auth manages password hashing and session cookies.

## Accounts and email

- `GET /api/account` — read the signed-in user's profile with a Bearer JWT, including `emailVerified`.
- `PATCH /api/account` — update the signed-in user's name, phone, Bangladesh district, address or validated raster profile photo using a Bearer JWT. Operators can edit their draft farm name before submitting a verification application. Role and email cannot be changed through this route.
- `POST /api/auth/send-verification-email` — resend the verification link with `email` and an optional trusted `callbackURL`.
- `GET /api/auth/verify-email` — Better Auth verifies the emailed token and redirects to the trusted callback.
- `POST /api/auth/request-password-reset` — request a reset link with `email` and `redirectTo` (use `/reset-password` once that frontend page is connected).
- `POST /api/auth/reset-password` — submit `token` and `newPassword`. Successful reset revokes existing sessions, including their JWTs.
- `POST /api/auth/change-password` — change the current password through the signed-in Better Auth session.
- `POST /api/auth/change-email` — request a verified address change through the signed-in session when email delivery is configured.

For real email delivery, set `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `EMAIL_FROM`, and the provider's `SMTP_USER` and `SMTP_PASSWORD` in the ignored server `.env`. Port 587 uses STARTTLS and port 465 uses implicit TLS when `SMTP_SECURE=true`. Set `AUTH_PUBLIC_URL` to the reachable frontend origin (which must also be trusted through `CLIENT_URL` or `CLIENT_ORIGINS`). Verification links expire after one hour and reset links after 30 minutes.

With SMTP configured, verification emails are sent automatically on registration. The frontend account screens support resending verification emails, changing an email address and recovering a password. After real email delivery is configured and tested, `AUTH_REQUIRE_EMAIL_VERIFICATION=true` requires verification before new sessions are issued. Without SMTP, ordinary sign-in and profile access still work; email delivery endpoints remain disabled.

## Business data models

The server initializes six business collections with strict MongoDB document validation and named indexes before accepting requests. Authentication collections continue to be managed by Better Auth.

| Collection | Purpose and key indexes |
| --- | --- |
| `crops` | Canonical crop catalog with unique slugs, category and publication status |
| `operator_profiles` | One farm profile per Better Auth user, with district and application review state |
| `harvest_batches` | Operator-owned harvests with unique listing slugs, inventory, harvest dates and marketplace filters |
| `orders` | Unique order numbers, buyer and operator ownership, fulfillment and reservation details |
| `payments` | Multiple payment attempts per order with unique provider references |
| `refunds` | Refund records with unique references and status |

Better Auth user references are stored as strings. Business document references use MongoDB ObjectIds. Dates are BSON dates, quantities are integer grams and money is integer paisa (BDT). The validators reject missing or unexpected fields, unsupported statuses, invalid types, and batch inventory above its total quantity. Order delivery requires an address. Optional provider transaction IDs use partial unique indexes so multiple pending attempts without an ID do not conflict.

Database validation establishes document structure; the later business APIs will implement authenticated ownership, reference lookups, reservation transactions, order transitions and payment amount verification. Existing business collections must have the expected validators. Validator changes require a deliberate migration and are never silently applied at startup. No sample business records are inserted automatically.

## Admin crop catalog

All routes below require an active administrator JWT.

| Method and path | Action |
| --- | --- |
| `GET /api/admin/crops` | List crops with optional `q`, `category`, `status`, `page` and `limit` filters. Returns pagination, status totals and each crop's real batch count. |
| `GET /api/admin/crops/:id` | Read a crop and its batch count. |
| `POST /api/admin/crops` | Create a crop, defaulting to draft status. |
| `PATCH /api/admin/crops/:id` | Update only the provided crop fields. |
| `DELETE /api/admin/crops/:id` | Permanently delete an unused crop. Crops with linked harvests or order history can only be archived. |

Create requests require `name`, `category`, and `description`. The categories are Fruit, Vegetable, Rice & Grain, Fish, Honey & Dairy, and Spice. Existing category names are accepted and normalized. Optional `season` describes the growing season. A lowercase hyphen-separated `slug` is generated from the name if omitted; provide a slug explicitly when a name cannot be converted. Optional `status` values are `draft`, `active`, and `archived`. Optional `imageUrl` accepts HTTPS URLs or local asset paths. Set `imageUrl` or `season` to `null` or an empty string to remove it. Names can be edited without changing their existing slugs; duplicate slugs return HTTP 409. Archive or restore crops by updating their status. List search matches literal text in names and slugs, with a maximum page size of 50.

## Farm operator applications and review

Farm operators can submit and manage their own application using their Bearer JWT. Administrators have separate review endpoints.

| Method and path | Action |
| --- | --- |
| `GET /api/operator/application` | Read the signed-in operator's application, or `null` if it has not been submitted. |
| `POST /api/operator/application` | Submit a new farm application for review. |
| `PATCH /api/operator/application` | Update a pending or rejected application and return it to pending review. |
| `GET /api/admin/operators` | Browse applications with `q`, `status`, `district`, `page` and `limit` filters, pagination and status totals. |
| `GET /api/admin/operators/:id` | Read an application and the linked operator's account details. |
| `PATCH /api/admin/operators/:id/review` | Verify, reject or reopen the application. |

Applications require `farmName` and `district`. Optional `contactPhone`, `address` and `description` can be changed or cleared with `null`. Application ownership comes from the authenticated account. Verified applications are read-only for operators until an administrator reopens them.

Review requests contain `status` (`verified`, `rejected`, or `pending`), `expectedUpdatedAt` (the application's most recent ISO timestamp), and `reviewNote` (required for rejected or reopened applications). An outdated review returns HTTP 409. MongoDB transactions synchronize the review decision and the account's verification flag, so an approval or revocation cannot be partially applied. Application writes require transaction-capable MongoDB. Existing JWTs with outdated verification claims stop working immediately; clients can request a fresh token.

## Farm operator harvest batches

These endpoints require a current verified farm operator JWT. Each operator can access only their own harvests.

| Method and path | Action |
| --- | --- |
| `GET /api/operator/batches/crops` | List active catalog crop choices with optional `q`, `page`, and `limit`. |
| `GET /api/operator/batches` | List owned batches with optional `q`, `status`, `cropId`, `page`, and `limit`; returns status totals and pagination. |
| `GET /api/operator/batches/:id` | Read an owned batch and linked crop. |
| `POST /api/operator/batches` | Create an owned draft or open listing for an active crop. |
| `PATCH /api/operator/batches/:id` | Update an owned batch using its current `expectedUpdatedAt` ISO timestamp. |
| `DELETE /api/operator/batches/:id` | Delete an owned batch without active reservations or fulfilled orders. |

New batches require `cropId`, `expectedHarvestAt` (an ISO date), `totalQuantityGrams` and `priceMinorPerKg` (positive safe integers). The editor also collects the listing title and growing district, with backward-compatible defaults from the selected crop and verified farm. The optional batch `imageUrl` overrides the crop photo. Optional `description` and `imageUrl` can be cleared with `null`. The server assigns the listing slug, operator, BDT currency and initial available quantity. The editor defaults to open, and the API continues to support draft batches. A stale edit returns HTTP 409.

The catalog details migration expands the existing crop and harvest validators without rewriting existing records. Run `node src/config/migrate-catalog-details.js` with a database account authorized for `collMod` via `MONGODB_MIGRATION_URI`, or update those two validators in Atlas Data Explorer. The migration checks the previous validator and is safe to retry.

Draft batches can open or cancel. Open batches can close, mark harvested or cancel, and closed batches can reopen, mark harvested or cancel. Harvested and cancelled batches are terminal. Opening requires an active crop and an expected harvest date that has not passed in Bangladesh. Only draft batches may change crop. Crop, price and harvest date changes are blocked once reservations or orders exist. Inventory edits preserve the quantity already reserved, and cancellations require existing reservations and active orders to be resolved. Transactional writes prevent conflicting edits from overwriting one another.

## Public marketplace

The following read-only endpoints are available without a session or JWT.

| Method and path | Action |
| --- | --- |
| `GET /api/marketplace/crops` | List active crops with optional `q`, `category`, `page` and `limit`. |
| `GET /api/marketplace/harvests` | List published harvests with search, filters, sorting, pagination and available district choices. |
| `GET /api/marketplace/harvests/:slug` | Read the same public fields for one published harvest. |

Harvest listings require open status, positive available stock, an upcoming or current harvest date in Bangladesh, an active crop, a verified farm profile, and a current verified operator account. Closed, cancelled, sold-out, archived or revoked listings return no public detail. Public data includes the listing title and image, crop details and season, farm and operator names, district, total and available quantity in grams, and price in paisa per kg; private account and review information is omitted.

Use `q` to search literal crop, farm or district text, `category`, `district`, `cropId`, `minPriceMinor` and `maxPriceMinor` for filters, and `sort` equal to `upcoming`, `low`, `high` or `newest`. Pages start at 1. Harvest lists default to 9 per page, crop lists default to 12, and both support a maximum of 50. Responses use `Cache-Control: no-store` to reflect current publication and stock.

## Buyer preorders and stock reservations

Authenticated buyers can reserve a published harvest with a Bearer JWT.

| Method and path | Action |
| --- | --- |
| `POST /api/buyer/orders` | Create a pending-payment preorder and reserve inventory. |
| `GET /api/buyer/orders` | List the current buyer's own orders with optional `status`, `page`, and `limit` filters. |
| `GET /api/buyer/orders/:id` | Read one order owned by the signed-in buyer. |

Order creation accepts a UUID `requestId`, `batchId`, positive integer `quantityGrams`, the displayed `expectedPriceMinorPerKg`, and `fulfillment` with `method` (`delivery` or `collection`), `contactName`, `contactPhone`, and `address` for delivery. The server reads the authoritative live harvest price, verifies publication and available stock, calculates the payable total in paisa with half-up rounding, and snapshots the crop, harvest date and fulfillment details. A different price or insufficient stock returns 409. Retrying a successful request with the same buyer and request ID returns the existing order; a different payload using that ID returns 409.

A MongoDB transaction creates the order and decrements available grams together. Unpaid reservations expire after 15 minutes. The server sweeps pending expirations every 30 seconds and restores stock exactly once in a transaction. Buyer reads and new preorder requests also release relevant expired stock. The order starts in `pending_payment`; payment checkout and later fulfillment transitions will be implemented next.

## JWT and role access

Protected API requests use the HTTP header `Authorization: Bearer <token>`. Better Auth signs a five-minute JWT using its MongoDB-backed encrypted signing keys. The API verifies the signature, issuer, audience, expiry, active session and current account role. Tokens are invalid immediately after logout, session removal or a change in role/verification.

- `GET /api/buyer/access` — buyers only.
- `GET /api/operator/access` — farm operators only.
- `GET /api/operator/verified-access` — verified farm operators only.
- `GET /api/admin/access` — administrators only.

A missing, invalid, expired, revoked or stale token returns HTTP 401. A valid token without the required role or operator verification returns HTTP 403. The route groups in `src/modules/access/access.routes.js` share reusable authorization middleware so later crop, harvest and order routes can inherit the appropriate guard.

These endpoints report account permissions. Administrator accounts remain server-provisioned.

Payments will use SSLCommerz first, with Stripe as the fallback if SSLCommerz cannot be integrated.

## Tests

`npm test` runs the local tests. To exercise authentication and account recovery against the configured MongoDB database, set `RUN_AUTH_INTEGRATION_TESTS=1` before running the tests. Integration tests capture email messages within the test process, create uniquely named temporary accounts and remove only their own records.

Set `RUN_DOMAIN_INTEGRATION_TESTS=1` to verify the business collection validators and unique indexes with temporary fixtures that are removed after the test.

Set `RUN_CROP_INTEGRATION_TESTS=1` to exercise the admin crop APIs, authorization, search, pagination and archive/restore behavior. The test removes its uniquely named temporary accounts and records.

Set `RUN_OPERATOR_INTEGRATION_TESTS=1` to verify application ownership, review decisions, concurrent review conflicts and JWT verification-claim revocation. The test removes its temporary users and applications.

Set `RUN_BATCH_INTEGRATION_TESTS=1` to exercise harvest ownership, crop selection, inventory invariants, status transitions and concurrent edit conflicts. The test removes its temporary users, profiles, crops and batches.

Set `RUN_MARKETPLACE_INTEGRATION_TESTS=1` to verify public listing eligibility, anonymous read access, privacy, sorting, pagination, filter validation and changes in publication or verification. The test removes its own temporary fixtures.

Set `RUN_ORDER_INTEGRATION_TESTS=1` to test buyer ownership, exact monetary totals, retries, concurrent stock reservations, expiration and publication rules. The test removes its temporary records.

## Google sign-in

Create a Google OAuth web application and register the frontend callback
URL (for development, http://localhost:3000/api/auth/callback/google).
For production, register the deployed trusted frontend origin and its
/api/auth/callback/google URL in Google Cloud. Set GOOGLE_CLIENT_ID and
GOOGLE_CLIENT_SECRET only in the ignored server .env. Google creates
buyer accounts by default. Existing accounts must connect Google from
their signed-in profile before using Google sign-in.

## Gemini harvest assistant

Configure an ignored server environment with GEMINI_API_KEY and optionally GEMINI_MODEL (defaults to gemini-3.1-flash-lite). The assistant is available via GET and POST /api/buyer/assistant and /api/operator/assistant, requiring the corresponding role JWT. POST receives only a question of up to 600 characters. The server supplies relevant currently published marketplace listings, calls Gemini in stateless mode, and validates the response before returning text and known listing references. Request limits are enforced per account and server instance.


## Minimum order and delivery charges

Harvest batches support minimumOrderGrams and deliveryFeeMinor. Existing batches default to a minimum of one kg (or their total quantity if smaller) and free delivery. Checkout validates the minimum and the expected delivery fee against the current batch, calculates the total in paisa, and snapshots the charged fee on the order. Collection has no delivery charge. Existing orders retain their original totals. For an existing database, run node src/config/migrate-order-terms.js with a database migration account via MONGODB_MIGRATION_URI. The migration verifies the previous validators, adds optional fields without rewriting documents, and is safe to retry.
