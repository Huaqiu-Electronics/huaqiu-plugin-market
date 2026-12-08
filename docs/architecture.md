# Huaqiu Plugin Market — architecture

## 1. What this service decides, and what it does not

Three decisions are deliberately kept apart (cross-repository rules, "one
architectural rule"):

| Decision | Owner |
| --- | --- |
| What is **approved and available** | this service |
| What **ships** in a desktop installation | the `hardware-engineering` profile (DSH bundle) |
| What is **installed and enabled locally** | the DSH Plugin Manager |

The marketplace never learns what a user has installed. It stores metadata,
workflow state and audit — never artifact bytes, never local runtime state.

## 2. Runtime shape

A modular monolith (spec §2): one Next.js application, one PostgreSQL database,
no message broker, no separate storage service.

```
src/
├── app/                        Next.js routes (HTTP + pages)
│   ├── api/v1/...              public catalog, submissions, administration
│   ├── (marketplace)/          public discovery site
│   └── admin/                  review portal (server actions)
├── modules/
│   ├── identity/               token → actor; roles resolved server-side
│   ├── catalog/                read model: approved plugins and versions
│   ├── submissions/            accept + verify + record a submission
│   ├── review/                 approve, reject, withdraw (transactional)
│   └── distribution/           artifact URL policy, ZIP inspection, manifests
├── infrastructure/
│   ├── database/               repository contract + Prisma and in-memory adapters
│   ├── datastream/             artifact-storage adapter seam
│   └── logging/                (see src/lib/logger.ts)
├── contracts/                  Zod schemas shared by routes and the OpenAPI doc
└── lib/                        config, errors, HTTP, rate limits, semver, container
```

Module boundaries are enforced at the **service** seam: a route imports
`catalog`, `submissions` or `review`, never a repository. One repository contract
is shared because publishing a version crosses several aggregates inside a single
transaction.

## 3. The submission pipeline

```
DSH Host                    Datastream                 Marketplace
   │  build ZIP, SHA-512        │                          │
   ├─────────── upload ────────►│                          │
   │◄────────── artifact URL ───│                          │
   ├──────────── POST /submissions {url, digest, manifest} ►│
   │                           │◄──── GET artifact ────────┤
   │                           ├───── bytes ───────────────►│
   │                           │                          ├─ recompute SHA-512
   │                           │                          ├─ inspect ZIP
   │                           │                          ├─ re-read package.json
   │                           │                          ├─ record PENDING version
   │◄──────────── 201 {id, status} ─────────────────────────┤
```

Order matters and is enforced by the service, not by convention:

1. **Ownership** — the package name belongs to one publisher; claiming another
   publisher's name is refused before the artifact is fetched.
2. **State** — an approved version cannot be resubmitted (immutable), a pending one
   cannot be submitted twice.
3. **Verification** — the bytes are fetched under policy, re-hashed, the archive is
   inspected, and `package.json` is re-read from the bytes and compared with the
   submission.
4. **Persistence** — plugin, version, submission and audit row commit in one
   transaction.

Because verification precedes persistence, a refused artifact leaves nothing
behind.

## 4. Artifact safety

* **URL policy** — HTTPS only, default port, no embedded credentials, host must be
  on `ARTIFACT_ALLOWED_HOSTS`, and the host must resolve to a public address. The
  DNS check exists because an allow-listed host name is not a guarantee.
* **Transport limits** — declared and streamed size caps, request timeout, at most
  two redirects, each re-checked against the policy.
* **Archive inspection** (no extraction to disk) — central-directory parse; refuses
  absolute paths, drive letters, `..`, duplicate normalized names, symlinks and
  other non-regular entry types, ZIP64, encryption, unsupported compression
  methods, too many entries, excessive expanded size, and excessive compression
  ratio.
* **Package shape** — exactly one package root, established from where
  `package.json` lives; entries outside that root are refused; the declared bundle
  patch and entry point must exist; `node_modules/`, `.git/`, `.env*` and
  `.plugin-manager/` are refused.

ZIP handling is implemented on Node's `zlib` rather than a library so every
refusal is code this repository can test — see `tests/archive.test.ts`.

## 5. Publication, immutability, withdrawal

`POST /admin/submissions/:id/approve` runs one transaction: version → `APPROVED`
with `publishedAt`, submission → `APPROVED`, review row appended, audit row
appended. Rejection runs the mirror image with the reason as the review comment.

A published version is immutable at three levels: the service refuses to update it
to any status other than `WITHDRAWN`, the Prisma adapter re-checks that rule, and
`(pluginId, version)` is unique. Replacing an artifact means publishing a new
version.

Withdrawal is reversible and non-destructive: a withdrawn plugin or version
disappears from the catalog, and no row is deleted. A plugin whose every version
is withdrawn (or pending, or rejected) leaves the catalog entirely — the catalog
lists only plugins that have at least one approved version, so a client cannot
follow a card to a version it cannot install.

## 6. Identity and authorization

Roles: anonymous (browse), contributor (submit, read own submissions), reviewer
(inspect and decide), administrator (ownership, publication, withdrawal).

The service runs no login of its own (spec §7). A request carries a Huaqiu token
(`x-user-token` header, or a `huaqiu_token` cookie set by the SSO front end when
browsing the portal); the token is verified against `HUAQIU_IDENTITY_URL`, which
answers with the canonical user id. Roles are recomputed on every request from the
persisted user row plus `ADMIN_USER_IDS` / `REVIEWER_USER_IDS`, so revoking a grant
takes effect on the next request and a browser-supplied role claim is discarded.

`ALLOW_DEV_IDENTITY=1` enables a header/cookie identity for the local loop and the
test suite. Production configuration refuses it, and refuses to boot without a
Huaqiu identity endpoint.

## 7. Failure behaviour

| Failure | Answer |
| --- | --- |
| Unknown plugin, or one with no approved version | `404 not_found` |
| Submission of another publisher's package name | `403 forbidden` |
| Duplicate or immutable version | `409 conflict` |
| Unsafe archive, missing manifest, identity/version mismatch | `422 unsupported_artifact` |
| Digest or size disagreement | `422 artifact_mismatch` |
| Token missing or invalid | `401 unauthorized` |
| Missing role | `403 forbidden` |
| Burst of submissions | `429 rate_limited` |
| Anything unexpected | `500 internal` with a logged stack, no internals on the wire |

## 8. Operational notes

* **Health** — `GET /api/health` reports database reachability; it answers `503`
  when a configured database is unreachable, so a broken deployment cannot sit
  behind a healthy load balancer.
* **Rate limits** — in-process token buckets, keyed by identity when authenticated
  and by client address otherwise. A multi-instance deployment moves this to the
  reverse proxy; the honest scope of the current implementation is one process.
* **Reverse proxy** — `PUBLIC_BASE_URL` configures absolute links;
  `x-forwarded-for` is trusted for rate-limit bucketing only.
* **Migrations** — `prisma migrate deploy` is a separate one-shot step
  (`docker-compose.yml` service `migrate`); the server never mutates the schema at
  boot.
* **Logs** — one JSON record per line with a fixed redaction list (tokens, cookies,
  authorization headers, digests).

## 9. Testing strategy

Ordinary tests run on the in-memory repository and a stub artifact source: no
PostgreSQL, no Datastream, no network. Prisma is exercised by deployment, not by
the suite, and every rule under test is enforced in the service layer — where both
adapters inherit it. Live Datastream checks are separate, opt-in, and never part of
`pnpm test` (spec §11).
