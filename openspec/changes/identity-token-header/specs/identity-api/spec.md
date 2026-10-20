## MODIFIED Requirements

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

## Decisions

- **A dedicated `X-Identity-Token` header over the `CF_Authorization` cookie alone.** Access
  rewrites the cookie for the identity application, so the identity service sees Access's
  token, not the user's, and refuses it on audience. A custom header passes through
  untouched. The cookie alone becomes right only if identity is no longer fronted by an
  Access application that replaces it.
- **Header first, cookie as fallback, rather than header only.** Local development has no
  Access in front and sends the cookie; dropping it would break that flow. Header-only
  becomes right once local development also supplies the header.
- **The earlier decision "Header names ... are left to implementation" no longer holds for
  this header.** Callers must send `X-Identity-Token`, so its name is part of the contract.
  The other header names stay as implemented.
- **No contract version bump.** Existing callers that send the cookie keep working through
  the fallback, so the change is compatible within `/v1`. A new version becomes right if the
  cookie fallback is ever removed.

## Requirement coverage

Anchor: milestone #1 (Identity API v1)

| # | Anchor requirement | Covered by |
|---|--------------------|-----------|
| 1 | One login, access to many apps with a role in each | Not affected - the data model is unchanged |
| 2 | Identity returns the same user and role Trainfree returns today | Req: Resolving a login returns the user and the role in the calling application (the user's token now reaches the service behind Access) |
| 3 | Unrecognized or invalid logins refused as Trainfree refuses them | Req: Resolving a login... (scenario: neither header nor cookie yields `401`); refusal codes otherwise unchanged |
| 4 | Taskflow and future apps can be registered and resolve a login without Trainfree | Req: Resolving a login... (every caller sends the token in `X-Identity-Token`) |
| 5 | Releasing Trainfree does not change identity, and vice versa | Not covered - the fix ships in identity; Trainfree must send the new header in its own change (out of scope per milestone), and the cookie fallback keeps current callers working |
| 6 | Stand-alone service resolving a login to user and role in a given app | Req: Resolving a login returns the user and the role in the calling application |
| 7 | Own data store for logins, users, roles, applications, with the stated cardinalities | Not affected - the data store is unchanged |
| 8 | A way for each app to identify itself | Not affected - the credential is unchanged |
| 9 | Parity with Trainfree's identity-api spec | Req: Resolving a login... (the cookie fallback preserves Trainfree's existing token source) |
| 10 | Independent versioning, callers can tell which version is live | Not affected - compatible within `/v1`, see Decisions |
| 11 | Standing up and deploying the service | Not covered as behavior - the fix is verified against the deployed Worker as a task |
| 12 | Loading Trainfree's logins, users, roles, with Trainfree registered | Not affected |
| 13 | Schema and high-level task breakdown (steps 1 to 5) | Not covered here - belongs in tasks.md |
