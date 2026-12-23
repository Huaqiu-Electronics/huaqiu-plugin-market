# Huaqiu Plugin Market

Catalog, submission and review service for Huaqiu DSH **plugins and skills**
(one first-class `Artifact` model, distinguished by `type: 'plugin' | 'skill'`).

Contributors upload a ZIP archive (`POST /api/v1/uploads`, multipart field
`file`) that carries `huaqiu-market.json` at its root (or inside one wrapper
directory) plus the package's usual manifest (`package.json` for plugins,
`<name>/SKILL.md` with YAML frontmatter for skills). The service verifies the
archive without extracting it to disk, records a pending version, and publishes
it only after a reviewer approves. The bytes stay in upload storage and are
served back from `GET /api/v1/files/...`; the marketplace never installs or
runs anything locally.

The DSH Plugin Manager (`@huaqiu/dsh-plugin-market`) consumes this API, owns
local installation (plugins via the DSH Plugin Manager bundle API, skills under
the skill roots), atomic updates, update checks and the share/preview/submit
flow.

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
one JSON file, rewritten atomically after every write. `POC_STORE_FILE=off` keeps
everything in memory instead, where a restart or a dev-server recompile starts
empty. Uploaded ZIPs are written to `UPLOAD_DIR` (`.data/uploads` by default)
in both modes.

Admin portal: open <http://localhost:3090/admin/submissions> and sign in at
`/login` with **`admin` / `huaqiu`** (POC build default — see below).
With `ALLOW_DEV_IDENTITY=1` you can instead pick an identity directly:

```text
http://localhost:3090/dev-login?user=reviewer&roles=admin
```

In the queue, the artifact name is a link to the exact uploaded bytes
(`Content-Disposition: attachment`, digest rechecked before serving and echoed
as `x-artifact-sha512`). **Open** goes to the decision page: approve, reject
with a reason (3–4,000 characters), withdraw the artifact or one version, and
release an expired reservation. The public site lives at `/` and `/artifacts`.

## Identity

A request proves a Huaqiu credential and names its holder, and the two facts come
from different places:

| Input | Who fills it | What it means |
| --- | --- | --- |
| `X-Token` header (legacy `x-user-token` / `huaqiu_token` cookie) | DSH Host / SSO front end | the credential to prove |
| `x-huaqiu-user` header / `huaqiu_user` cookie | DSH Host (from the same session) | whose credential it is |
| `x-huaqiu-nickname`, percent-encoded | DSH Host | display name, optional |

The token is checked with `GET https://www.eda.cn/api/token/validate?token=…`,
which answers `{ code: 200000, result: boolean }` and **no user id**. Hence the
second input: the marketplace knows a credential is live, and the Host says who
holds it. Set `HUAQIU_IDENTITY_URL` only if you have an endpoint that resolves
the user itself; it is then preferred and nothing is taken on trust.

| Situation | Answer |
| --- | --- |
| no token | anonymous — browsing works |
| token the platform rejects | `401 the supplied Huaqiu token is not valid` |
| token accepted, no `x-huaqiu-user` | `400 the x-huaqiu-user header is required` |
| check unreachable | `503 the Huaqiu token check is unavailable; retry shortly` |

### POC sign-in

The POC build ships one account so the portal is walkable without a Huaqiu
session: **`admin` / `huaqiu`**, at `/login`. It is configured by
`POC_ADMIN_USERNAME` / `POC_ADMIN_PASSWORD`, folded into the admin bootstrap
grant, and consulted **only** when a request carries no Huaqiu credential — a
real session always wins, and a *rejected* token is never rescued by the cookie.

The session is a stateless `HttpOnly` cookie (`poc_session`) signed with a key
derived from the password: changing the password signs everyone out, and there is
no session store to keep. `POC_PASSWORD_LOGIN=0` removes the account and 404s
`/login`; do that before the service is reachable by anyone outside the POC.
This is a demo affordance, not an identity integration.

`ALLOW_DEV_IDENTITY=1` adds a header/cookie identity behind all of that
(`x-dev-user`, `x-dev-roles`, or `/dev-login`). It is a **fallback**: a request
that carries a Huaqiu token is still checked against the platform. Production
configuration refuses the flag outright.

## Docker

```bash
docker compose up --build
```

`docker-compose.yml` starts PostgreSQL, applies migrations once (`migrate`
service), then runs the marketplace on port 3090. Nothing is baked into the image:
configuration is environment-only.

## API

Base path `/api/v1`, contract in [`docs/api/openapi.yaml`](docs/api/openapi.yaml),
architecture and the reasoning behind each rule in
[`docs/architecture.md`](docs/architecture.md).

| Endpoint | Purpose |
| --- | --- |
| `GET /categories` | Enabled categories, stable sort order |
| `GET /artifacts` | Approved catalog: type/category/q/publisher/compatibility filters, sort, pagination |
| `GET /artifacts/:id` | Artifact metadata + approved versions |
| `PATCH /artifacts/:id` | Owner or admin edits editable metadata |
| `GET /artifacts/:id/versions` | Approved versions, newest first |
| `POST /artifacts/:id/versions` | Owner submits a new version (fresh upload, strictly greater SemVer) |
| `GET /artifacts/:id/versions/:version` | Installation metadata: artifact URL, SHA-512, size, manifest, compatibility |
| `POST /artifacts/check-updates` | Latest approved version for each installed artifact identity |
| `POST /uploads` | Multipart `file` upload: inspect + verify archive, store bytes, return `uploadId` |
| `GET /uploads` | Own uploads (paginated) |
| `GET /me/artifacts` | Artifacts owned by the caller |
| `GET /me/submissions` | Own submissions (filters: status, type, q, page) |
| `GET /me/submissions/:id` | Own submission, or any for a reviewer |
| `POST /submissions` | Create a submission from a fresh upload (plugin or skill) |
| `POST /submissions/:id/resubmit` | Replace bytes of a rejected submission, keep id and history |
| `GET /files/:uploadId/:fileName` | Serve stored artifact bytes (attachment, SHA-512 header) |
| `GET /admin/submissions` | Review queue (`status`, `type`, `q`, pagination) |
| `GET /admin/submissions/:id` | Submission detail with review history |
| `POST /admin/submissions/:id/approve` | Publish the version (transactional) |
| `POST /admin/submissions/:id/reject` | Record the reason, leave it unpublished |
| `GET /admin/submissions/:id/artifact` | Download the exact verified bytes |
| `POST /admin/artifacts/:id/withdraw` | Withdraw an artifact from the catalog (non-destructive) |
| `POST /admin/artifacts/:id/versions/:version/withdraw` | Withdraw one published version, recompute latest |
| `POST /admin/reservations/:type/:name/release` | Release an unpublished name reservation |
| `GET /health` (and `/api/health`) | Liveness + database reachability + storage kind |

`huaqiu-market.json` (required, `schemaVersion: 1`) declares `{ type, name,
version }` and must agree with both the submission claims and the package's own
manifest. Plugin archives additionally carry `package.json` at the package root
with `name`/`version`, optional `main` and `dsh.bundle.patch` that must exist,
and optional `engines.dsh` (validated SemVer range, copied to compatibility);
`node_modules/`, `.git/`, `.env*`, `.npmrc`, `.yarnrc`, `.netrc` and
`.plugin-manager/` are refused. Skill archives carry exactly one top-level
`<name>/` directory with `SKILL.md` whose YAML frontmatter must declare matching
`name` and a non-empty `description`.

Error envelope: `{ "error": { "code", "message", "details?" } }` with codes
`invalid_input` (400), `unauthorized` (401), `forbidden` (403), `not_found`
(404), `conflict` (409), `rate_limited` (429), `artifact_mismatch` /
`unsupported_artifact` (422), `internal` (500). Health answers `503` with
`status: "degraded"` when the store is unreachable. Conflicts carry a
machine-readable `details.reason` (`artifact_name_reserved`,
`version_pending`, `version_published`, `version_not_greater`,
`submission_not_rejected`, `artifact_withdrawn`).

## Checks

```bash
pnpm typecheck
pnpm test        # 155 unit/integration tests: repository adapters, routes, services
pnpm build       # Next.js standalone output
```

## Repository layout

```text
src/app/            Next.js routes: public marketplace, admin portal, /api/v1
src/contracts/      Zod schemas mirrored by the OpenAPI document
src/modules/
  identity/         token → actor; roles resolved server-side
  categories/       enabled category validation
  distribution/     ZIP inspection, plugin/skill verification, artifact download
  uploads/          multipart upload → verified, stored bytes
  artifacts/        submission, new versions, resubmission, metadata editing, /me
  catalog/          public catalog read model + update checking
  review/           queue, approve, reject, withdraw, release reservation
src/infrastructure/
  database/         repository contract + Prisma, file-backed and in-memory adapters
  storage/          UploadStorage seam + local-directory adapter
src/lib/            config, errors, HTTP, rate limits, semver, container
prisma/             schema + migrations (categories seeded)
tests/              service, route, adapter and archive safety tests
docs/               API contract and architecture
```

## What this service does not do

No npm/GitHub install sources, no local installation or activation, no DSH
runtime management, no execution sandbox, no payments, no general-purpose
extension platform. The marketplace never learns what a user has installed.
