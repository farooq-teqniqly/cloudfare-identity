## Purpose

Defines how the identity service's data store is provisioned and how a release is
stamped, deployed, and verified, so the live build is always identifiable and a deploy
cannot silently run an unknown or half-configured build.

## ADDED Requirements

### Requirement: The data store can be provisioned repeatably
The repository SHALL provide an operator command that provisions the service's data
store and reports its identifier. Running it when the store already exists SHALL change
nothing and report the existing identifier. The identifier SHALL be committed in the
Worker configuration, since it names the store and grants no access.
**Rationale**: Standing up the service must not depend on hand-run console steps, and a
rerun after a partial failure must be safe.

#### Scenario: Store does not exist
- **WHEN** the operator runs the provisioning command and no store named `cloudfare-identity` exists
- **THEN** the store is created and its identifier is printed

#### Scenario: Store already exists
- **WHEN** the operator runs the provisioning command and the store already exists
- **THEN** no store is created, the existing identifier is printed, and the command exits successfully

#### Scenario: Cloudflare is unreachable or credentials are missing
- **WHEN** the provisioning command cannot list or create stores
- **THEN** it exits non-zero with a message naming the failure, and creates nothing

### Requirement: A release is identified by its tag and commit
A release SHALL be cut by pushing a tag of the form `vMAJOR.MINOR.PATCH`. The pipeline
SHALL stamp the deployed Worker with that tag as `version` and the 7-character abbreviated
commit hash of the tagged commit as `commit`.
**Rationale**: A tag is the human-readable release name and the commit is the exact
source, so either one alone leaves an ambiguity (moved tags, or an unnamed build).

#### Scenario: Tag push stamps the build
- **WHEN** the tag `v0.0.1` is pushed on a commit whose short hash is `abc1234`
- **THEN** the deployed Worker reports `version` `v0.0.1` and `commit` `abc1234`

#### Scenario: Tag not on main is refused
- **WHEN** a version tag is pushed on a commit that is not an ancestor of `main`
- **THEN** the pipeline fails before deploying anything

#### Scenario: Non-version tag is ignored
- **WHEN** a tag that does not match `vMAJOR.MINOR.PATCH` is pushed
- **THEN** no deploy runs

### Requirement: The live build is discoverable
`GET /api/version` SHALL respond `200` with a JSON object holding the deployed `version`,
the deployed `commit`, and the contract version(s) served (`versions`). The response
SHALL NOT be cacheable. If the deployed stamp is absent or empty the service SHALL
respond `503` with a JSON error body, except when running under local development, where
both stamp fields report `local`.
**Rationale**: Callers and CI need to know exactly which build is live, and a deployed
build with no stamp is a pipeline fault that must be visible rather than masked by a
default.

#### Scenario: Stamped build
- **WHEN** a client requests `GET /api/version` on a build deployed as `v0.0.1` at `abc1234`
- **THEN** the response is `200` with `version` `v0.0.1`, `commit` `abc1234`, `versions` `["v1"]`, and `Cache-Control: no-store`

#### Scenario: Deployed without a stamp
- **WHEN** the deployed Worker has no `version` or no `commit` value
- **THEN** `GET /api/version` responds `503` with a JSON error body and the fault is logged

#### Scenario: Local development
- **WHEN** the Worker runs under local development with no stamp supplied
- **THEN** `GET /api/version` responds `200` with `version` `local` and `commit` `local`

### Requirement: The deploy pipeline migrates, deploys, and verifies
On each version tag the pipeline SHALL apply pending data-store migrations to the remote
store, then deploy the Worker with the stamp, then poll the live `/api/version` and fail
unless it reports the stamp just deployed within a bounded number of attempts. A failed
migration SHALL stop the pipeline before the Worker is deployed.
**Rationale**: The new Worker must never serve against a schema it does not match, and a
deploy that did not take effect must fail loudly instead of looking successful.

#### Scenario: Deploy verified
- **WHEN** the Worker is deployed as `v0.0.1` at `abc1234` and the live endpoint then reports exactly that stamp
- **THEN** the pipeline succeeds

#### Scenario: Stamp never matches
- **WHEN** the live endpoint does not report the deployed stamp within the poll limit
- **THEN** the pipeline fails and names the expected and last reported stamp

#### Scenario: Endpoint returns malformed data
- **WHEN** the live endpoint responds with something that is not a JSON object with non-empty string `version` and `commit`
- **THEN** the pipeline fails without retrying indefinitely

#### Scenario: Migration fails
- **WHEN** applying migrations to the remote store fails
- **THEN** the Worker is not deployed and the pipeline fails

#### Scenario: Required secret is missing
- **WHEN** a Cloudflare credential the pipeline needs is not configured
- **THEN** the pipeline fails with a message naming the missing secret

## Decisions

- Chose tag-driven stamping (`vX.Y.Z` plus short commit, injected at deploy) over a
  stamp committed in the repo or a Cloudflare-assigned version id: the tag is the
  release name already used in Trainfree, nothing needs a commit to bump, and the commit
  ties the build to exact source. A Cloudflare version id would be right if releases were
  ever cut outside git.
- Replaced the single `build` field with `version` and `commit` while keeping
  `versions`. The endpoint therefore reports the build and the served contract versions,
  as the identity-api-v1 version requirement states. That requirement's former wording
  ("build stamp") is updated in identity-api-v1's spec as part of this change so the two
  specs agree.
- Dropped the Worker's default stamp. Trainfree reports `local` when its vars are absent;
  here a missing stamp is a 503 in any deployed Worker and `local` appears only under local
  development, so a pipeline that forgot to stamp is caught by the verify step instead of
  passing. The `local` path would be unnecessary if tests always supplied a stamp.
- Committed the data-store identifier rather than injecting it at deploy: it is an
  identifier, not a secret, and a committed value keeps local and CI configuration the
  same. Injection would be right if several environments each needed a different store.
- Provisioning is a one-time operator script, separate from the deploy pipeline, so the
  pipeline's credential never needs permission to create stores. Folding it into the
  pipeline would be right if environments were created on demand.
- Verification uses an Access service token only if Access fronts the deployed origin;
  whether it does is not decided here, so the verify step takes optional credentials and
  sends them when supplied.

## Requirement coverage

Anchor: milestone #1 (Identity API v1)

| # | Anchor requirement | Covered by |
|---|--------------------|-----------|
| 1 | A person has one login and can be given access to many apps, with a role in each | Not covered - data model belongs to the D1 schema task (#8) |
| 2 | Identity holds Trainfree's who-may-sign-in and role data, returned with parity | Not covered - Trainfree load task (#14) |
| 3 | Unrecognized or invalid logins are refused as Trainfree refuses them | Not covered - resolve-a-login tasks (#11 to #13) |
| 4 | Taskflow and future apps can register and resolve without Trainfree | Not covered - provisioning and resolve tasks (#9, #10, #13) |
| 5 | Releasing Trainfree does not change identity, and vice versa | Req: A release is identified by its tag and commit; Req: The deploy pipeline migrates, deploys, and verifies. Mechanism only: identity has its own tag, pipeline, and Worker, so a Trainfree release cannot deploy it. No scenario tests independence directly, so no task criterion claims it |
| 6 | Stand-alone identity service resolving a login to a user and role in a given app | Not covered - service behavior tasks (#11 to #13) |
| 7 | Its own data store for logins, users, roles, and applications | Req: The data store can be provisioned repeatably (the store itself); its contents are Not covered - schema task (#8) |
| 7a | One login belongs to one user, and a user has one login | Not covered - schema task (#8) |
| 7b | A role belongs to exactly one application | Not covered - schema task (#8) |
| 7c | A user can have many applications and an application many users, with exactly one role per access | Not covered - schema task (#8) |
| 8 | A way for each app to identify itself | Not covered - credential gate task (#11) |
| 9 | Parity with Trainfree's identity behavior | Not covered - resolve and load tasks (#13, #14) |
| 10 | Independent versioning, callers can tell which version is live | Req: A release is identified by its tag and commit; Req: The live build is discoverable |
| 11 | Standing up and deploying the service | Req: The data store can be provisioned repeatably; Req: The deploy pipeline migrates, deploys, and verifies |
| 12 | Loading Trainfree's logins, users, and roles, with Trainfree registered as an application | Not covered - Trainfree load task (#14) |
| 13 | Schema and high-level task breakdown (steps 1 to 5) | Schema: Not covered - schema task (#8). Task breakdown: this change's tasks.md covers only the provisioning, stamp, and deploy slices |
