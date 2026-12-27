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

## Applying provisioning from a file

Loads applications, their roles, and users (each user is a login plus their role in an application) into the real D1 database from one local JSON file.

1. **Sign in to Cloudflare.** Run `npx wrangler login`, or set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (exported, or saved in `.env`, which `npm run provision:data` loads when present).
2. **Create the tables** if the database is new: `npx wrangler d1 migrations apply cloudfare-identity --remote`. Deploys do this too, but only when a release tag is pushed.
3. **Create the input file.** Copy `provisioning.example.json` to `provisioning.local.json`. That name is git-ignored, so no identity data is committed.
4. **Fill it in** (see below).
5. **Run it:** `npm run provision:data -- provisioning.local.json`.
6. **Run it again.** The second run must report all zeros, which confirms it is safe to repeat.

The file has two optional lists, applied in this order:

```json
{
  "applications": [
    {
      "name": "Trainfree.Admin",
      "audience": "the-access-application-audience-tag",
      "roles": ["Administrator", "User"]
    }
  ],
  "users": [
    {
      "email": "ada@example.com",
      "applicationName": "Trainfree.Admin",
      "roleName": "Administrator"
    },
    {
      "email": "bob@example.com",
      "applicationName": "Trainfree.Admin",
      "roleName": "User"
    }
  ]
}
```

- **`applications`**: one entry per app. `name` and `audience` must each be unique. `roles` lists every role name the app has, and may be empty. Roles belong to one app, so two apps can each have a `User` role. Adding a role later means adding its name to `roles` and rerunning; existing roles are untouched.
- **`users`**: one entry per person per application. `email` is the login (the Cloudflare Access email), and it creates the user too. `applicationName` and `roleName` must already exist, either in `applications` above or from an earlier run. To give one person access to a second app, add another entry with the same `email` and the other app; the existing login is reused. Changing someone's role is rejected, because existing rows are never modified.

The runner opens a remote `DB` binding through the operator-only `wrangler.operator.jsonc` (`remote: true`), so tests never reach the real database. Each entry is handled on its own: a malformed entry, an unknown application or role, or a conflicting role is logged and reported, nothing is written for it, and the rest still run. The command prints a summary (`applicationsCreated`, `rolesAdded`, `usersCreated`, `accessGranted`, `failures`) and exits non-zero if any entry failed.

To inspect the result, run an ad hoc query against the remote database:

```
npx wrangler d1 execute cloudfare-identity --remote --command "SELECT l.provider_identifier AS email, a.name AS app, r.name AS role FROM access x JOIN logins l ON l.user_id = x.user_id JOIN applications a ON a.id = x.application_id JOIN roles r ON r.id = x.role_id"
```

Without `--remote`, `d1 execute` queries a local database, not production.

### Allowing invited users through Cloudflare Access

Set `ACCESS_POLICY_ID` in `.env` and the same command also adds each provisioned user's email to that Access policy, so inviting someone is one step.

1. In Zero Trust, create a reusable policy with the **Allow** action for invited users, attach it to each user-facing Access application, and copy its ID.
2. Create an API token with **D1: Edit**, **Access: Apps and Policies: Edit**, and **Workers Scripts: Edit**. Set `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `ACCESS_POLICY_ID` in `.env`. `wrangler login` alone is not enough for the policy update.

The summary lists the addresses added under `emailsAllowed`. A failed update is reported as the `accessPolicy` failure; the database rows stay, and rerunning retries the update. The command only adds addresses. Removing someone is still done by hand in both places, and their entry must also come out of the provisioning file, or the next run allows them again.

Each update rewrites the whole policy, so run one provisioning command at a time and do not edit the policy in the dashboard while it runs; otherwise one change can overwrite the other. Give the policy no **Exclude** or **Require** rules: the command does not check them, so it can report an address as allowed that Access still refuses.

## Resolving a login

`GET /v1/identity` resolves a signed-in login to `{ email, userId, role }`, plus `sessionId` when the Access token carries a per-login identifier. A caller sends `X-Identity-Application` (a registered application name, for example `Trainfree.Admin`), `X-Identity-Credential` (that application's credential), and the end user's token in `X-Identity-Token`. Access replaces the `CF_Authorization` cookie on requests to a gated Worker, so the cookie is only read as a fallback when the header is absent or empty, which keeps local development working. Unidentified callers get `404`, refused tokens `401`, logins with no role in the application `403`, and signing key or data store failures `503`, all as `{ "error": string }`.

The Worker needs `ACCESS_TEAM_DOMAIN` (the team name in `https://<team>.cloudflareaccess.com`) as a variable, and one credential secret per application, named `<CALLER>_INTERNAL_KEY` (`ADMIN_INTERNAL_KEY` for `Trainfree.Admin`). Without a valid `ACCESS_TEAM_DOMAIN` the endpoint answers `503`.

### Adding an application secret

The secret is the value the application sends in `X-Identity-Credential`. A caller whose secret is not set is refused, so set it before the application's first call. Never commit it or put it in `wrangler.jsonc`.

1. **Generate a value.** Use a long random string, for example `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`.
2. **Deployed Worker.** Run `npx wrangler secret put ADMIN_INTERNAL_KEY` and paste the value at the prompt (replace `ADMIN_INTERNAL_KEY` with the application's secret name). Run `npx wrangler secret list` to confirm the name is present; wrangler never shows the value. Rotating is the same command with a new value, after which the application must send the new one.
3. **Local development.** Copy `.dev.vars.example` to `.dev.vars` (git-ignored), uncomment `ADMIN_INTERNAL_KEY`, and set a throwaway value. `npm run dev` reads it.
4. **Give the application its copy.** Store the same value in the calling application's own secret store, and send it as `X-Identity-Credential` with `X-Identity-Application: Trainfree.Admin`.

To register a new application, add its name and secret name to `CREDENTIAL_SECRETS` in `src/identity/credential-gate.js`, then repeat the steps above with that secret name.

## Manual HTTP tests (Bruno)

`bruno/` is a [Bruno](https://www.usebruno.com/) collection for exercising the API by hand; it is not run in CI. Open the folder as a collection, pick the `local` or `production` environment, and run a request or the whole folder.

1. Copy `bruno/.env.example` to `bruno/.env` (git-ignored) and fill in the values. `IDENTITY_CREDENTIAL` is the application's `*_INTERNAL_KEY` secret (for `wrangler dev`, the value in `.dev.vars`). `ACCESS_TOKEN` is a current end-user Access token (the `CF_Authorization` value), which is short-lived; the requests send it in `X-Identity-Token`.
2. For `local`, start the Worker with `npx wrangler dev`.
3. For `production`, also set `IDENTITY_BASE_URL`, `CF_ACCESS_CLIENT_ID`, and `CF_ACCESS_CLIENT_SECRET` (the Access service token from "Locking down public access"); every request sends the token's two headers.
4. The `get-identity-ok` request needs a seeded login and a valid token; the other `identity` requests and `get-version` need neither. Prefer `local` or staging for the seeded case.

## Downloading the database to a development machine

Exports the remote D1 database to a SQL file, then loads it into the local database that `npm run dev` uses. The export contains real identities (emails), so it goes in the git-ignored `backups/` folder and is never committed.

1. **Sign in to Cloudflare.** Run `npx wrangler login`, or set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
2. **Export the data.** Create the folder first if it does not exist (`mkdir backups`), because wrangler does not create it. Then run `npx wrangler d1 export cloudfare-identity --remote --no-schema --table applications --table roles --table users --table logins --table access --output=backups/identity-data.sql`. Naming the tables keeps wrangler's own `d1_migrations` rows out of the file; they would collide with the local ones in step 4. Without `--remote`, the command exports the local database instead. When a migration adds a table, add it to the `--table` list.
3. **Create the local tables:** `npx wrangler d1 migrations apply cloudfare-identity --local`.
4. **Load the data:** `npx wrangler d1 execute cloudfare-identity --local --file=backups/identity-data.sql`.

To start over, delete the `.wrangler/state` folder (this also clears any other local Worker state, such as KV or R2) and repeat steps 3 and 4. Loading data into tables that already hold the same rows fails on the unique constraints, and a load that fails partway can leave some rows behind, so reset first when reloading.

To inspect the local copy, add `--local` to an ad hoc query: `npx wrangler d1 execute cloudfare-identity --local --command "SELECT COUNT(*) FROM users"`.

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
