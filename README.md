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

## Releasing

Push a tag of the form `vMAJOR.MINOR.PATCH` on a commit that is on `main` (for example `git tag v0.0.1 && git push origin v0.0.1`). The `Deploy to Cloudflare Workers` workflow then applies pending D1 migrations from `migrations/` to the remote database and deploys the Worker stamped with `VERSION` (the tag) and `COMMIT` (the 7-character commit hash). A tag off `main` fails before anything deploys, and other tag names start no deploy. A migration failure stops the pipeline before the Worker is deployed.

The repository needs the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets; the pipeline names whichever is missing. The token needs Workers edit and D1 edit permission.

After deploying, the workflow polls the live `/api/version` (24 attempts, 10 seconds apart) and fails unless it reports the version and commit just deployed; the failure names the expected stamp and the last one reported. Set the `APP_BASE_URL` repository variable to verify a custom hostname instead of the `workers.dev` URL. If Cloudflare Access fronts the origin, also set the `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` secrets; both are sent as a service token, and neither is needed otherwise. To check a deployed build by hand: `BASE_URL=... EXPECTED_VERSION=v0.0.1 EXPECTED_COMMIT=abc1234 node scripts/verify-stamp.js`.
