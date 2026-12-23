# Huaqiu Plugin Market — architecture

## 1. What this service decides, and what it does not

| Decision | Owner |
| --- | --- |
| What is **approved and available** | this service |
| What **ships** in a desktop installation | the `hardware-engineering` profile (DSH bundle) |
| What is **installed and enabled locally** | the DSH Plugin Manager (`@huaqiu/dsh-plugin-market`) |

The marketplace never learns what a user has installed. It stores metadata,
workflow state and audit, plus the uploaded artifact bytes in its own upload
storage; it never installs, extracts to a live root, or runs anything.

## 2. Runtime shape

A modular monolith: one Next.js application, one PostgreSQL database (or the
file-backed/in-memory repository), one local upload-storage directory behind a
replaceable `UploadStorage` seam.

```
src/
├── app/                        Next.js routes (HTTP + pages)
│   ├── api/v1/...              catalog, uploads, submissions, me, admin, files, health
│   ├── (marketplace)/          public discovery site (/ and /artifacts)
│   └── admin/                  review portal (server actions)
├── modules/
│   ├── identity/               token → actor; roles resolved server-side
│   ├── categories/             enabled categories; category validation
│   ├── distribution/           ZIP inspection, plugin/skill verification, download
│   ├── uploads/                multipart upload → verify → store → Upload row
│   ├── artifacts/              submissions, new versions, resubmit, metadata, /me
│   ├── catalog/                public read model + update checking
│   └── review/                 queue, approve, reject, withdraw, release reservation
├── infrastructure/
│   ├── database/               repository contract + Prisma, file-backed, in-memory
│   └── storage/                UploadStorage seam + local-directory adapter
├── contracts/                  Zod schemas shared by routes and the OpenAPI doc
└── lib/                        config, errors, HTTP, rate limits, semver, container
```

Routes import services only; services import the repository contract. One
repository contract is shared because publishing a version crosses several
aggregates inside a single transaction. `buildServices(overrides)` in
`src/lib/container.ts` is parked on `globalThis` so a dev-server recompile keeps
the same in-memory state.

Both **plugins and skills** are first-class artifact types of one `Artifact`
model: identity is `(type, name)`, versions are `ArtifactVersion`, and each
submission carries one `Upload`. Overview/version rows store the artifact URL,
SHA-512, size and manifest snapshot (`installationMetadata`), so the catalog can
describe an installable version without touching archive bytes.

## 3. Upload → submission → publication

```
DSH Host / Plugin Manager                    Marketplace
   │  POST /api/v1/uploads (multipart file)      │
   ├─────────────────────────────────────────────►│ inspect ZIP (no extraction)
   │                                              │ parse huaqiu-market.json
   │                                              │ verify plugin/skill shape
   │◄──── 201 { id, artifact:{url,sha512,size} } ─┤ store bytes, Upload row
   │                                              │
   │  POST /api/v1/submissions {uploadId, ...}    │
   ├─────────────────────────────────────────────►│ re-read stored bytes
   │                                              │ re-check size + SHA-512
   │                                              │ verify against claims
   │                                              │ one transaction:
   │                                              │  artifact reservation/claim
   │                                              │  pending version + submission
   │                                              │  bind upload, audit row
   │◄──────────── 201 submission view ────────────┤
   │                                              │ reviewer approve/reject
   │  GET /api/v1/artifacts/:id/versions/:version │
   │◄──── installation metadata (url,sha512,…) ───┤
```

Order matters and is enforced by the service, not by convention:

1. **Upload verification** — the upload route inspects the archive with the
   configured limits and refuses malformed/unsafe packages before storing bytes.
2. **Ownership and identity reservation** — an identity `(type, name)` is
   reserved by its first pending submission. Another contributor is refused
   while that reservation is younger than `RESERVATION_TTL_DAYS`; an expired
   reservation is reclaimed (the stale draft artifact is deleted). A published
   identity is permanently owned by its publisher (`403 forbidden`).
3. **Version state** — version strings must be strictly greater than the latest
   published version on a new-version submission; a pending or published version
   string cannot be reused. A rejected submission is changed only by
   resubmitting it (`POST /submissions/:id/resubmit`), which keeps the
   submission id and review history.
4. **Verification before persistence** — submission and resubmission re-read the
   stored bytes, re-check size and digest, and verify the archive against the
   claimed type/name/version/manifest snapshot. A refusal leaves no rows behind.
5. **Transactional persistence** — a new/updated version, the submission row,
   upload binding and audit event commit together.

## 4. Archive safety and artifact shape

* **ZIP inspection** (no extraction) — central-directory parse; refuses ZIP64,
  encryption, methods other than STORE/DEFLATE, absolute paths, drive letters,
  `..`, NUL, duplicate normalized names, symlinks and other non-regular entries,
  too many entries, excessive expanded size and excessive compression ratio.
  Individual entries are inflated with a bounded output length.
* **`huaqiu-market.json`** — `{ schemaVersion: 1, type, name, version }` at the
  archive root, or inside exactly one wrapper directory (no entries outside it).
  It must agree with the submission claim and the package's own manifest.
* **Plugin** — `package.json` at the package root with matching `name`/`version`;
  optional `main` and `dsh.bundle.patch` must exist; optional `engines.dsh` must
  be a valid SemVer range and is copied into `compatibility.dsh`. Exactly one
  package root; `node_modules/`, `.git/`, `.env*`, `.npmrc`, `.yarnrc`,
  `.netrc` and `.plugin-manager/` are refused.
* **Skill** — exactly one top-level `<name>/` directory matching the skill name;
  `<name>/SKILL.md` with YAML-subset frontmatter declaring matching `name` and a
  non-empty `description`; boolean flags and `metadata` mapping are checked.

ZIP handling is implemented on Node's `zlib` rather than a library so every
refusal is code this repository can test — see `tests/archive.test.ts`.

## 5. Publication, immutability, withdrawal

`POST /admin/submissions/:id/approve` runs one transaction: version →
`approved` with `publishedAt`, submission → `approved`, artifact
`latestPublishedVersion` recomputed as the highest approved version and
`updatedAt` bumped, review row appended, audit row appended. Rejection requires
a reason of 3–4,000 characters; version and submission become `rejected` with
`publishedAt` cleared and a review row carries the reason. Nothing is deleted.

A published version is immutable: the service refuses updates except to
`withdrawn`, and `(artifactId, version)` is unique.

Withdrawal is reversible and non-destructive, admin-only:

* `POST /admin/artifacts/:id/withdraw` marks the artifact withdrawn; the whole
  artifact disappears from the catalog while all rows stay.
* `POST /admin/artifacts/:id/versions/:version/withdraw` withdraws one approved
  version and recomputes `latestPublishedVersion` from the remaining approved
  ones. A withdrawn version cannot be installed, updated to, or resubmitted.
* `POST /admin/reservations/:type/:name/release` deletes an unpublished draft
  artifact and its pending/rejected submissions so another contributor can claim
  the name; published identities cannot be released.

The catalog lists only active artifacts with at least one approved version.

## 6. Identity and authorization

Roles: anonymous (browse), contributor (upload, submit, read own submissions,
edit own metadata), reviewer (inspect queue, approve/reject, download artifacts),
administrator (plus withdraw and release reservation).

The service runs no login of its own. A request carries a Huaqiu token
(`X-Token` header, legacy `x-user-token`, or `huaqiu_token` cookie). Roles are
recomputed on every request from the persisted user row plus `ADMIN_USER_IDS` /
`REVIEWER_USER_IDS`, so revoking a grant takes effect on the next request and a
browser-supplied role claim is discarded.

The token is checked against `HUAQIU_VALIDATE_URL` (default
`https://www.eda.cn/api/token/validate`), which answers
`{ code: 200000, result: boolean }` and never whose the credential is. The
caller is therefore named in `x-huaqiu-user`, read only after the token is
accepted:

- no token → anonymous (the catalog stays readable);
- token the platform rejects → `401 unauthorized`;
- token accepted but no `x-huaqiu-user` → `400 invalid_input`;
- `HUAQIU_IDENTITY_URL` resolves the user itself and is preferred when set.

`ALLOW_DEV_IDENTITY=1` adds a header/cookie identity (`x-dev-user`,
`x-dev-roles`, `/dev-login`) as a fallback that only answers requests with no
Huaqiu token. Production refuses the flag and a plaintext validate URL.

### POC portal account

The proof-of-concept build additionally accepts a password at `/login`
(`POC_ADMIN_USERNAME` / `POC_ADMIN_PASSWORD`, default `admin` / `huaqiu`).
It is a fallback in the provider chain (consulted only when the base provider
reports "no credential present"; a rejected token is never rescued) and its
external id is folded into the admin bootstrap grant. The session is a stateless
signed cookie; changing the password signs everyone out. This is a deliberate
POC exception: one shared account, no lockout. Set `POC_PASSWORD_LOGIN=0` before
facing anything outside the POC.

## 7. Failure behaviour

| Failure | Answer |
| --- | --- |
| Unknown artifact/version/submission, or artifact with no approved version | `404 not_found` |
| Another publisher's identity, or missing role | `403 forbidden` |
| Reserved/pending/published version, non-greater version, not rejected, withdrawn artifact | `409 conflict` (+ `details.reason`) |
| Unsafe archive, missing/extra manifest, identity/version claim mismatch | `422 unsupported_artifact` |
| Upload size over limit, invalid metadata input | `400/413 invalid_input` |
| Stored bytes missing or digest disagreement on download | `409 conflict` / `502` |
| Token missing or invalid | `401 unauthorized` |
| Burst of uploads/submissions | `429 rate_limited` |
| Anything unexpected | `500 internal`, logged stack, no internals on the wire |

## 8. Operational notes

* **Health** — `GET /api/v1/health` (alias `/api/health`) pings the repository,
  reports storage kind and answers `503` when unreachable.
* **Upload storage** — `UploadStorage { put, read, owns }`; the local adapter
  writes `<UPLOAD_DIR>/<uploadId>.zip` via temp+rename and serves bytes through
  `GET /api/v1/files/<uploadId>/<fileName>` with attachment headers and
  `x-artifact-sha512`. Upload IDs are unguessable (`upl_` + 24 hex) and the
  stored URL is only exposed through edition metadata / submission views, so
  bytes cannot be enumerated from the catalog.
* **Rate limits** — in-process token buckets keyed by identity/client address.
* **Migrations** — `prisma migrate deploy` is a separate one-shot step; the
  server never mutates the schema at boot. Categories are seeded by the migration
  and re-seeded by the file/memory adapters.
* **File-backed store** — without `DATABASE_URL`, state lives in a JSON snapshot
  written atomically after every mutation; a corrupt snapshot is moved aside
  (`.corrupt-<ts>`).

## 9. Testing strategy

Ordinary tests (`pnpm test`, 155 tests) run on the in-memory repository, the
in-memory upload storage stub and real service/route code: no PostgreSQL, no
network. Repository contract tests run the same suite against the in-memory and
file-backed adapters. Prisma is exercised by deployment; every business rule is
enforced in the service layer so all adapters inherit it.
