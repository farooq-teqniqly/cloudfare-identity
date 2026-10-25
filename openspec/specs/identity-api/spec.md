# identity-api Specification

## Purpose

A stand-alone identity service shared by every app. It resolves a signed-in login to a
user and that user's role in the calling app, so no app carries its own identity logic
and no app's release timeline is coupled to identity's.

## Requirements

### Requirement: Identity is a stand-alone service with its own data store
The service SHALL be deployed and released independently of every app that calls it,
and SHALL own its own data store. No app SHALL read or write that store directly.
**Rationale**: Sharing one copy of identity logic that is tied to a single app's
releases couples every app to that app's timeline; duplicating it per app forces each
copy to be maintained and kept consistent.

#### Scenario: Releasing an app does not change identity
- **WHEN** a calling app (for example Trainfree) is released
- **THEN** the deployed identity service and its data store are unchanged

#### Scenario: Releasing identity does not require an app release
- **WHEN** a new compatible build of the identity service is deployed
- **THEN** calling apps continue to resolve logins with no release of their own

### Requirement: Logins, users, applications, roles, and access are modeled explicitly
The data store SHALL hold logins, users, applications, roles, and per-application access
with these rules:
- A login belongs to exactly one user, and a user has exactly one login. The schema
  guarantees a login has exactly one user (NOT NULL foreign key) and a user has at most one
  login (UNIQUE); the write path SHALL create the user and its login together in one
  atomic D1 batch so no user exists without a login.
- A login is unique by its provider name and provider identifier together.
- A role belongs to exactly one application, and a role name is unique only within its
  application, so the same role name in two applications is two separate roles.
- A user MAY have access to many applications, and an application MAY have many users.
- A user's access to an application carries exactly one role, and that role SHALL belong
  to the same application.

**Rationale**: One person is one user however many apps they can reach, while roles stay
scoped to an app so an administrator in one app is not implicitly one in another.

#### Scenario: One user has access to two applications
- **WHEN** a user is granted access to two applications, each with its own role
- **THEN** the data store holds one login and one user for that person and two separate
  access records, each with its own role

#### Scenario: Same role name in two applications are separate roles
- **WHEN** two applications each define a role named "User"
- **THEN** they are two distinct roles, and granting one does not grant the other

#### Scenario: Role from another application is rejected
- **WHEN** a user's access to application A is recorded with a role that belongs to
  application B
- **THEN** the data store refuses the record

#### Scenario: Second login for a user is rejected
- **WHEN** a second login is recorded for a user who already has one
- **THEN** the data store refuses the record

### Requirement: Resolving a login returns the user and the role in the calling application
`GET /v1/identity` SHALL authenticate the end user, then respond `200` with
`{ "email": string, "userId": string, "role": string }`, where `role` is the user's role
in the calling application. It MAY include `"sessionId": string` (32 lowercase hex
characters, never the raw token claim) only when the verified token carried a per-login
identifier; callers SHALL treat its absence as normal. If deriving `sessionId` fails,
the service SHALL omit it, log a warning, and still respond `200`.

The end user's token SHALL be read from the `X-Identity-Token` request header. When that
header is absent or empty, the service SHALL fall back to the `CF_Authorization` cookie.
When both are present, the header SHALL win and the cookie SHALL be ignored. When neither
carries a token, authentication fails.
**Rationale**: `userId` lets apps populate owner columns without a second lookup;
`sessionId` is optional because the underlying claim is not a documented-stable contract.
`role` is the app's own role name, so `Administrator` and `User` keep their Trainfree
meaning. Behind a service-token-only Access application, Access replaces the caller's
`CF_Authorization` cookie with its own token for the identity application, so the end
user's token only survives in a header Access does not rewrite. The cookie fallback keeps
local development, where no Access sits in front, working.

#### Scenario: Provisioned user with access resolves
- **WHEN** a correctly identified app presents a valid token for a user who has access to
  that app
- **THEN** the service responds `200` with that user's `email`, `userId`, and the role
  held in that app

#### Scenario: Same person resolves differently per application
- **WHEN** one person has role "Administrator" in app A and "User" in app B, and each app
  resolves their login
- **THEN** app A receives `Administrator` and app B receives `User`, with the same
  `userId`

#### Scenario: Login identifier present adds sessionId
- **WHEN** the verified token carries a per-login identifier
- **THEN** the `200` body contains `sessionId` and it is not the raw claim value

#### Scenario: Login identifier absent omits sessionId
- **WHEN** the verified token carries no per-login identifier
- **THEN** the `200` body contains `email`, `userId`, and `role` and no `sessionId`

#### Scenario: Token in the header resolves
- **WHEN** a correctly identified app sends the end user's valid token in `X-Identity-Token`
  and no cookie
- **THEN** the service responds `200` for that user

#### Scenario: Header wins over the cookie
- **WHEN** a request carries the end user's valid token in `X-Identity-Token` and a
  different token, for example Access's own, in `CF_Authorization`
- **THEN** the service authenticates the header token and responds `200` for that user

#### Scenario: Cookie is used when the header is absent
- **WHEN** a request carries a valid token in `CF_Authorization` and no `X-Identity-Token`
- **THEN** the service authenticates the cookie token and responds `200`

#### Scenario: Neither header nor cookie carries a token
- **WHEN** a correctly identified app sends neither `X-Identity-Token` nor `CF_Authorization`
- **THEN** the service responds `401` with the standard JSON error body

### Requirement: Unrecognized or invalid logins are refused with Trainfree's status codes
The service SHALL respond `401` when it cannot authenticate the request (a missing,
malformed, expired, wrong-issuer, or wrong-audience token), and `403` once authentication
has succeeded but the login is unknown, the user has no access to the calling
application, or the role cannot be resolved, with no distinction between those cases.
Every non-`200` response SHALL be `application/json` with a stable `{ "error": string }`
body.
**Rationale**: Parity with Trainfree. Callers treat a non-JSON response as an expired
sign-in, so a denial that is not valid JSON would be misread.

#### Scenario: Expired token is refused
- **WHEN** a request presents an expired token
- **THEN** the service responds `401` with a JSON error body

#### Scenario: Unknown login is refused
- **WHEN** a request presents a valid token for an email with no login record
- **THEN** the service responds `403` with a JSON error body

#### Scenario: Known user without access to the calling application is refused
- **WHEN** a valid token belongs to a user who has access only to a different application
- **THEN** the service responds `403` with a JSON error body

### Requirement: Token verification is performed by identity itself
The service SHALL verify the token's signature, issuer, audience, and expiry against the
identity provider's published keys for the configured team domain. The issuer SHALL
match the configured team domain. The audience check SHALL require the calling
application's configured audience to be a member of the token's `aud` array, never
strict equality against the whole claim, and never acceptance of any audience from a
shared list.
**Rationale**: A structurally valid token from an unexpected issuer must be rejected,
and a token issued for one app must not satisfy another app's call.

#### Scenario: Wrong issuer is refused
- **WHEN** a correctly signed token has an issuer other than the configured team domain
- **THEN** the service responds `401`

#### Scenario: Multi-element aud containing the caller's audience succeeds
- **WHEN** the token's `aud` array contains the calling application's audience alongside
  others
- **THEN** the audience check passes

#### Scenario: Token issued for another application is refused
- **WHEN** app A calls with a token whose `aud` contains only app B's audience
- **THEN** the service responds `401`

### Requirement: Each app identifies itself with its own credential
Every request SHALL name the calling application and present that application's
credential. The service SHALL compare the presented credential only with the one held
for the named application, and SHALL respond `404` (not `401` or `403`) when the
application is unknown, or the credential is missing or wrong, before evaluating the
token at all. The `404` body SHALL be the standard `{ "error": string }` JSON.
**Rationale**: The application name is self-reported, so a shared credential would let
any holder claim to be any app and obtain that app's audience and roles. A `404` avoids
confirming the endpoint to a prober, and checking before the token means a valid token
alone proves nothing.

#### Scenario: Correct credential for the named application proceeds
- **WHEN** a request names application A and presents A's credential
- **THEN** the service proceeds to token verification and role lookup

#### Scenario: Another application's credential cannot claim this application
- **WHEN** a request names application A but presents B's credential
- **THEN** the service responds `404` without evaluating the token

#### Scenario: Valid token with missing credential still yields 404
- **WHEN** a request presents a valid token but no credential
- **THEN** the service responds `404` with the standard JSON error body

### Requirement: Applications and their roles are registered by the operator
An operator SHALL be able to register an application (name, audience, credential) and
its roles, and add a user's login, user, and per-application access, through a
provisioning procedure and not through the service's request interface. Provisioning a
user SHALL check whether the login and its paired user already exist, do nothing for
that part if so, and otherwise write both together atomically.
**Rationale**: There is no admin interface in this version. Atomic, idempotent
provisioning means a crash leaves either nothing or the full identity, never a login
with no user that could never resolve a role.

#### Scenario: Re-running provisioning is a no-op
- **WHEN** provisioning runs for a login and access that already exist
- **THEN** no data changes

#### Scenario: Failure partway leaves no orphan
- **WHEN** provisioning fails after starting to create a new login and user
- **THEN** neither the login nor the user exists, and a retry succeeds

#### Scenario: Registering a second application needs no change to the first
- **WHEN** an operator registers a new application and its roles
- **THEN** existing applications resolve logins exactly as before

### Requirement: Role lookup matches provider and identifier together and is never cached
The service SHALL find a login by provider name and provider identifier together, never
by identifier alone, and SHALL read the role from the data store on every call.
**Rationale**: The same identifier may recur under a second provider, and matching on it
alone could grant another provider's role. Fresh reads make a role change effective
immediately without cache invalidation.

#### Scenario: Same identifier under another provider resolves the right row
- **WHEN** two logins share an identifier but differ in provider name
- **THEN** the lookup returns the role for the Cloudflare Access login only

#### Scenario: Role change is effective on the next call
- **WHEN** a user's role in an application is changed between two calls
- **THEN** the second call returns the new role

### Requirement: Identity extraction sits behind a provider seam
Extraction of identity from a request SHALL go through a single seam with Cloudflare
Access as its only implementation, and the provider name stored on logins SHALL be one
shared constant used by both provisioning and lookup.
**Rationale**: No second provider is built now. The seam keeps Access-specific parsing
in one place, and a single constant prevents a spelling mismatch from refusing every
valid login.

#### Scenario: Provisioning and lookup agree on provider name
- **WHEN** provisioning writes a login for a Cloudflare Access identity
- **THEN** the lookup finds it using the same provider name

### Requirement: Infrastructure failures surface as 503
The service SHALL respond `503` with the standard JSON error body when the signing keys
cannot be fetched and none are cached, or when the data store errors or times out, and
SHALL NOT let an unhandled exception surface as an uncaught `5xx`. Signing keys SHALL be
cached while honoring the response's own cache lifetime.
**Rationale**: `401` and `403` mean "evaluated and refused", while `503` means "could not
evaluate", which callers must be able to tell apart.

#### Scenario: Key fetch fails with no cache
- **WHEN** the signing keys cannot be fetched and none are cached
- **THEN** the service responds `503` with a JSON error body

#### Scenario: Data store error
- **WHEN** the role lookup errors or times out
- **THEN** the service responds `503` with a JSON error body

#### Scenario: Cached keys are reused within their lifetime
- **WHEN** a second request arrives before the cached keys expire
- **THEN** verification uses the cached keys with no new fetch

### Requirement: The contract is versioned and the live version is discoverable
The identity contract SHALL be published under a version in its path (`/v1/...`), and a
published version SHALL remain compatible for existing apps. A breaking change SHALL be
introduced as a new version. The service SHALL expose `GET /api/version` returning the
deployed version, the deployed commit, and the contract version(s) it serves (`versions`),
and the deploy pipeline SHALL verify that the version and commit reported after deploy
match the ones deployed.
**Rationale**: Apps release on their own schedules, so identity cannot change what
`/v1` means under them, and callers and CI need to know which build is live.

#### Scenario: Deployed stamp is verified
- **WHEN** the pipeline deploys the service and then polls `GET /api/version`
- **THEN** the reported version and commit equal the deployed ones, and the pipeline fails if not

#### Scenario: Compatible build keeps v1 behavior
- **WHEN** a new compatible build is deployed
- **THEN** every `/v1` request and response that worked before still works unchanged

### Requirement: Trainfree is registered and its identities are loaded with parity
Trainfree SHALL be registered as two applications, `Trainfree.Admin` and
`Trainfree.Workout`, each with its own audience, credential, and roles (Administrator,
User). `Trainfree.Admin` is registered first; `Trainfree.Workout` is registered once its
Access application and audience exist. Trainfree's existing logins, users, and roles
SHALL be loaded so that each login resolves, as each calling application, to the same
`userId`, `email`, and role that Trainfree returns today. The load SHALL be repeatable
without creating duplicates.
**Rationale**: Trainfree stores `userId` as an owner column, so a changed id would
orphan existing data, and the move must not change who can sign in or in what role. Its
two callers already use separate audiences, so they are separate applications here.

#### Scenario: Existing login resolves identically
- **WHEN** a login that Trainfree resolves today is resolved through identity as
  Trainfree
- **THEN** the response has the same `userId`, `email`, and role

#### Scenario: Load is repeatable
- **WHEN** the load runs a second time
- **THEN** no duplicate logins, users, or access records are created
