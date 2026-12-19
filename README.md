# KrishiHaat Server

Express API for a farm-to-home harvest pre-order platform.

## Phase 1 setup

Prerequisite: Node.js 24 (tested during initialization).

```bash
npm ci
npm run dev
```

Copy `.env.example` to `.env` to customize the port and allowed client origin. Visit `http://localhost:5000/api/health` to verify the API is up.

```bash
npm test
```

## Planned modular structure

Feature-based modules will live in `src/modules`. Each database-backed module will contain its own routes, controller, service and model. Shared configuration and security middleware will live in `src/config` and `src/middlewares`.

Phase 1 includes the Express setup and health endpoint only. MongoDB configuration, Better Auth and domain features are not yet implemented.
