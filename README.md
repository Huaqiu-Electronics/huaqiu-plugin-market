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

With no `DATABASE_URL` the service keeps its state in `POC_STORE_FILE`
(`.data/marketplace-store.json` by default) instead of PostgreSQL: one process,
one JSON file, rewritten atomically after every write. Artifact verification
still fetches the submitted URL over the network in that mode — it never depended
on the database. `POC_STORE_FILE=off` keeps everything in memory instead, where a
restart or a dev-server recompile starts empty. Set `ARTIFACT_SOURCE=offline` to
turn verification off deliberately.

Admin portal: open <http://localhost:3090/admin/submissions> and sign in at
`/login` with **`admin` / `huaqiu`** (POC build default — see [POC sign-in](#poc-sign-in)).
With `ALLOW_DEV_IDENTITY=1` you can instead pick an identity directly:

```text
http://localhost:3090/dev-login?user=reviewer&roles=admin
```

In the queue, the plugin name is a link to the artifact itself: it downloads the
exact bytes the submission was verified from (`Content-Disposition: attachment`,
so the page underneath does not move), and the digest is rechecked before the
bytes are served. **Open** goes to the decision page.

## Identity

A request proves a Huaqiu credential and names its holder, and the two facts come
from different places:

| Input | Who fills it | What it means |
| --- | --- | --- |
| `x-user-token` header / `huaqiu_token` cookie | DSH Host / SSO front end | the credential to prove |
| `x-huaqiu-user` header / `huaqiu_user` cookie | DSH Host (from the same session) | whose credential it is |
| `x-huaqiu-nickname`, percent-encoded | DSH Host | display name, optional |

The token is checked with `GET https://www.eda.cn/api/token/validate?token=…`,
which answers `{ code: 200000, result: boolean }` and **no user id** — the same
endpoint `@huaqiu/dsh-auth` uses. Hence the second input: the marketplace knows
a credential is live, and the Host says who holds it. Set `HUAQIU_IDENTITY_URL`
only if you have an endpoint that resolves the user itself; it is then preferred
and nothing is taken on trust.

| Situation | Answer |
| --- | --- |
| no token | anonymous — browsing works |
| token the platform rejects | `401 the supplied Huaqiu token is not valid` |
| token accepted, no `x-huaqiu-user` | `400 the x-huaqiu-user header is required` |
| check unreachable | `503 the Huaqiu token check is unavailable; retry shortly` |

### POC sign-in

The POC build ships one account so the portal is walkable without a Huaqiu
session: **`admin` / `huaqiu`**, at `/login`. It is configured by
`POC_ADMIN_USERNAME` / `POC_ADMIN_PASSWORD` (defaults shown), folded into the
admin bootstrap grant, and consulted **only** when a request carries no Huaqiu
credential — a real session always wins, and a *rejected* token is never rescued
by the cookie, so a stale token still reports a stale token.

The session is a stateless `HttpOnly` cookie (`poc_session`) signed with a key
derived from the password: changing the password signs everyone out, and there is
no session store to keep. `POC_PASSWORD_LOGIN=0` removes the account and 404s
`/login`; do that before the service is reachable by anyone outside the POC.
This is a demo affordance, not an identity integration — one shared account, no
lockout, and no per-user audit trail.

`ALLOW_DEV_IDENTITY=1` adds a header/cookie identity behind all of that
(`x-dev-user`, `x-dev-roles`, or `/dev-login`). It is a **fallback**: a request
that carries a Huaqiu token is still checked against the platform, so a dev flag
no longer discards real credentials, and a request with no token authenticates by
header as before. Production configuration refuses the flag outright.

If every authenticated call answers `401 authentication is required`, that is
this deployment resolving no identity at all — not an expired token. That
fallback no longer exists; a misconfigured instance now refuses the request in a
way that names the cause.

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

Two rules govern the compatibility filters (`dsh=`, `manager=`), and the DSH
plugin applies the same ones locally before it offers an install:

- A requirement the plugin does **not** declare is never a rejection. The client
  sends its own `dsh` and `manager` on every request, so treating "unpinned" as
  "incompatible" would hide every plugin that never pinned one.
- A prerelease runtime (`0.2.2-rc.1`) is admitted by a range that would accept
  its release (`>=0.2.0-rc.1 <0.3.0-0`), because DSH itself ships prereleases.
  The range's bounds still decide, so `<0.3.0-0` keeps `0.3.0-rc.1` out, and an
  exact pin still means the release.
| `POST /admin/plugins/:name/versions/:version/withdraw` | Withdraw one version |
| `GET /api/health` | Liveness + database reachability |

Identities are Huaqiu identities. A caller presents the token it already holds
(`x-user-token`); roles are resolved server-side from the persisted user row and
the deployment's bootstrap lists. There is no password system here.

## Checks

```bash
pnpm typecheck
pnpm test        # 152 unit/integration tests, in-memory + stub artifacts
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
