# Solektra OS Backend

API, authentication, authorization, and database access for Solektra OS.

## Requirements

- Node.js 22 or newer
- Docker Desktop, for local PostgreSQL

## Setup

1. Copy environment defaults:

```bash
cp .env.example .env
```

Replace `SESSION_SECRET` with a random string of at least 32 characters. The value in `.env.example` is a placeholder and is rejected in production.

2. Start PostgreSQL:

```bash
docker compose up -d
```

3. Install dependencies and apply migrations:

```bash
npm install
npx prisma migrate dev
```

4. Optional local administrator, read from the environment and created once:

```text
ADMIN_EMAIL=admin@solektra.rw
ADMIN_PASSWORD=a-password-with-letters-and-a-number
```

The password is not stored in Git. Set it in `.env` before the first start.

5. Start the API:

```bash
npm run start:dev
```

The API listens on `http://localhost:3000`. PostgreSQL is published on host port `54329` so it does not collide with a PostgreSQL instance already listening on the default ports. Health check: `GET /api/v1/health`.

## Checks

```bash
npm test
npm run test:e2e
npm run lint
npm run typecheck
npm run build
```

Integration tests use `TEST_DATABASE_URL` and expect the `solektra_test` database created by the Docker init script.

## Boundaries

This repository is independent of the frontend repository. Product documentation lives outside this repository in `../doc` and is not part of this Git history.
