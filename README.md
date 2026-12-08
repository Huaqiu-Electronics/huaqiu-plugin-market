# Huaqiu Plugin Market

Catalog, submission and review service for Huaqiu DSH plugins. Contributors
submit a ZIP artifact that already lives on the Huaqiu Datastream service; the
marketplace re-fetches it, verifies its SHA-512 and its package manifest, an
administrator approves it, and only then does a version become discoverable and
installable.

The DSH Plugin Manager (`@huaqiu/dsh-plugin-market`) consumes the versioned API.
This service never manages local plugin installation or runtime state.

## Quick start

```bash
cp .env.example .env
pnpm install
pnpm db:generate
pnpm db:migrate:dev     # needs the PostgreSQL from .env
pnpm dev                # http://localhost:3090
```

With no `DATABASE_URL` the service runs on an in-memory repository and a stub
artifact source: useful for working on the UI, not for keeping data.

Local admin access:

```text
http://localhost:3090/dev-login?user=reviewer&roles=admin
```

## Docker

```bash
docker compose up --build
```

`docker-compose.yml` starts PostgreSQL, applies migrations once (`migrate`
service), then runs the marketplace on port 3090. Nothing is baked into the image:
configuration is environment-only, and `docker-compose.yml` refuses to start the
app if migrations fail.

## API

Base path `/api/v1`, contract in [`docs/api/openapi.yaml`](docs/api/openapi.yaml),
architecture and the reasoning behind each rule in
[`docs/architecture.md`](docs/architecture.md).

| Endpoint | Purpose |
| --- | --- |
| `GET /plugins` | Approved catalog: search, category, sort, pagination, compatibility filters |
| `GET /plugins/:name` | Metadata + approved versions |
| `GET /plugins/:name/versions` | Approved versions |
| `GET /plugins/:name/versions/:version` | Immutable artifact URL, SHA-512, size, manifest, compatibility |
| `POST /submissions` | Submit an uploaded artifact reference (authenticated) |
| `GET /submissions/:id` | Own submission, or any for a reviewer |
| `POST /submissions/:id/resubmit` | Replace the artifact of a rejected submission |
| `GET /admin/submissions` | Review queue |
| `POST /admin/submissions/:id/approve` | Publish the version |
| `POST /admin/submissions/:id/reject` | Record the reason, leave it unpublished |
| `POST /admin/plugins/:name/withdraw` | Remove a plugin from the catalog |
| `POST /admin/plugins/:name/versions/:version/withdraw` | Withdraw one version |
| `GET /api/health` | Liveness + database reachability |

Identities are Huaqiu identities. A caller presents the token it already holds
(`x-user-token`); roles are resolved server-side from the persisted user row and
the deployment's bootstrap lists. There is no password system here.

## Checks

```bash
pnpm typecheck
pnpm test        # 90 unit/integration tests, in-memory + stub artifacts
pnpm build       # Next.js standalone output
```

Live Datastream verification is intentionally outside `pnpm test`: ordinary tests
must never depend on a third-party service (spec §11).

## Repository layout

```text
src/app/            Next.js routes: public site, admin portal, /api/v1
src/modules/        identity, catalog, submissions, review, distribution
src/infrastructure/ database (Prisma + in-memory), artifact source adapter
src/contracts/      Zod schemas mirrored by the OpenAPI document
prisma/             schema + migrations
tests/              service, boundary and route tests
docs/               API contract and architecture
```

## What this service does not do

No npm or Git installation source, no DSH plugin-index compatibility, no local
plugin installation or activation, no DSH runtime management, no execution
sandbox, no payments, no general-purpose extension platform (spec §12).
