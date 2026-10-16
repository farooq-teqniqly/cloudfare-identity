# cloudfare-identity

CloudFare Identity achieves access to many applications from a single login.

## Required tooling

- Node.js 22 or above (the major version in `.nvmrc` is what CI uses). Run `npm ci` after cloning; it also activates the git hooks in `.githooks/`.
- [actionlint](https://github.com/rhysd/actionlint/releases) and [ShellCheck](https://github.com/koalaman/shellcheck/releases): single binaries, unpacked anywhere on `PATH`. The pre-commit hook and the `workflow-lint` CI job use them; the hook fails a commit that stages a workflow or shell file when either is missing.

## Running tests locally

1. Install dependencies with `npm ci`. This also activates the git hooks in `.githooks/`.
2. Run the full suite once with `npm test`.
3. Watch mode while developing: `npx vitest`.
4. Run one file with `npx vitest run tests/version/version-handler.test.js`, or filter by name with `npx vitest run -t "BuildStamp"`.
5. Coverage (text and LCOV in `coverage/`): `npx vitest run --coverage`.

Before pushing, also run `npm run lint` and `npm run format:check`. `npm run build` does a Wrangler dry-run bundle of the Worker.

Local `wrangler dev` overrides are optional; see `.dev.vars.example`.

Unit tests never touch the network or a real D1 database; dependencies are injected.

If Vitest fails to start on Windows with "Cannot find native binding", install the missing optional binary without changing the lockfile: `npm install --no-save @rolldown/binding-win32-x64-msvc@<version>`, using the version `npm ls rolldown` reports.

## Git hooks

`npm ci` activates the hooks in `.githooks/`.

- `pre-commit` formats staged files with Prettier, then lints staged JavaScript with ESLint and staged workflows and shell scripts with actionlint and ShellCheck.
- `pre-push` runs `npm run format:check`, `npm run lint`, `npm run build`, and `npm test`. A push that touches only docs skips them.

## Provisioning the D1 database

One-time operator step, separate from deploys. Copy `.env.example` to `.env` and set `CLOUDFLARE_API_TOKEN` (needs D1 edit permission) and `CLOUDFLARE_ACCOUNT_ID`, then run `npm run provision`. It creates the `cloudfare-identity` database if absent and prints its identifier either way, so reruns are safe. Commit that identifier as `database_id` in `wrangler.jsonc`; it names the store and grants no access.

## Registering an application

Provisioning is an operator procedure, not an endpoint on the service. `registerApplication` in `src/provisioning/register-application.js` takes a D1 binding and registers an application (`name`, `audience`) with its `roles` in one D1 batch, so a failure leaves nothing behind:

```js
await registerApplication({
  db: env.DB,
  name: "Trainfree",
  audience: "<Access application audience tag>",
  roles: ["Administrator", "User"],
});
```

It returns `{ applicationId, created, addedRoles }`. Re-running with the same values writes nothing; roles missing from an existing application are added; existing rows are never modified, so registering another application leaves the others untouched. A name or audience that belongs to a different application throws `ApplicationConflictError`. The application's credential is a Worker secret and is never written to the database, so it is set separately and not passed to this function.

## Adding a user

Also an operator procedure. Register the application and its roles first, then call `provisionUser` in `src/provisioning/provision-user.js`. It adds a user's Cloudflare Access login (the email) and their access to one application with one role:

```js
await provisionUser({
  db: env.DB,
  email: "ada@example.com",
  applicationName: "Trainfree",
  roleName: "Administrator",
});
```

It returns `{ userId, created, accessGranted }`. A new login, its user, and the access are written in one D1 batch, so a failure leaves nothing behind and a retry starts clean. A failed write is retried once with fresh reads, which reconciles a concurrent call that provisioned the same login or access first; an optional `logger` with a `warn` function receives a warning when that retry begins. Re-running with the same values writes nothing. To give an existing user another application, call it again with that application and role; the existing login is reused and only the access row is added. Emails match ignoring ASCII case, and an email with leading or trailing whitespace is rejected with `TypeError`, since it would never match an Access token. An unregistered application or a role the application does not have throws `RangeError`, and existing access with a different role throws `AccessConflictError` (existing rows are never modified). The login's provider name is the shared `ACCESS_PROVIDER_NAME` constant in `src/identity/provider.js`, which lookup uses too.

## Releasing

Push a tag of the form `vMAJOR.MINOR.PATCH` on a commit that is on `main` (for example `git tag v0.0.1 && git push origin v0.0.1`). The `Deploy to Cloudflare Workers` workflow then applies pending D1 migrations from `migrations/` to the remote database and deploys the Worker stamped with `VERSION` (the tag) and `COMMIT` (the 7-character commit hash). A tag off `main` fails before anything deploys, and other tag names start no deploy. A migration failure stops the pipeline before the Worker is deployed.

The repository needs the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets; the pipeline names whichever is missing. The token needs Workers edit and D1 edit permission.

After deploying, the workflow polls the live `/api/version` (24 attempts, 10 seconds apart) and fails unless it reports the version and commit just deployed; the failure names the expected stamp and the last one reported. Set the `APP_BASE_URL` repository variable to verify a custom hostname instead of the `workers.dev` URL. If Cloudflare Access fronts the origin, also set the `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` secrets; both are sent as a service token, and neither is needed otherwise. To check a deployed build by hand: `BASE_URL=... EXPECTED_VERSION=v0.0.1 EXPECTED_COMMIT=abc1234 node scripts/verify-stamp.js`.

## Locking down public access

A deployed Worker is reachable by anyone at its `workers.dev` URL until Cloudflare Access is put in front of it. This service decides who may sign in, so gate it at the edge with a service-token-only Access application. The app-credential gate and token verification inside the Worker stay in place as a second layer. One-time setup in the Cloudflare dashboard (Zero Trust):

1. **Service token.** Under Access controls, Service credentials, create a service token named `cloudfare-identity`. Copy the client ID and secret now; Cloudflare shows the secret only once.
2. **Policy.** Under Access controls, Policies, create a policy named `cloudfare-identity` with the action **Service Auth** and one Include rule, **Service Token**, selecting the token from step 1. Naming the specific token (not "Any Access service token") keeps other services' tokens out.
3. **Application.** Under Access controls, Applications, create a **Self-hosted** application named `cloudfare-identity` whose domain is the Worker's hostname (for example `cloudfare-identity.<account>.workers.dev`). Attach the policy from step 2 and no other.
4. **Repository secrets.** Set `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` to the token from step 1 so the deploy workflow's verify step can reach the gated endpoint. If the application uses a custom hostname instead of `workers.dev`, also set the `APP_BASE_URL` repository variable to it. A gated origin without these secrets fails the verify step after its retries, although the Worker is already deployed by then.
5. **Check.** An anonymous request, including from a browser, returns `403` with the Cloudflare Access error page:

   ```
   curl -i https://<hostname>/api/version
   ```

   With the token it returns the build stamp:

   ```
   curl -H "CF-Access-Client-Id: <id>" -H "CF-Access-Client-Secret: <secret>" https://<hostname>/api/version
   ```

A browser is expected to get `403`: Service Auth never offers a login page. To allow a person to open the endpoint in a browser, add a second policy with the **Allow** action that includes their email. Every caller (each app, and CI) then needs its own service token; to add a caller, create a token and add it to the policy's Include rules. Creating the application through the API instead needs an API token with Access Apps and Policies edit permission, which the deploy token does not have.
