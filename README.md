# cloudfare-identity

CloudFare Identity achieves access to many applications from a single login.

## Required tooling

- Node.js 22 or above (the major version in `.nvmrc` is what CI uses). Run `npm ci` after cloning; it also activates the git hooks in `.githooks/`.
- [actionlint](https://github.com/rhysd/actionlint/releases) and [ShellCheck](https://github.com/koalaman/shellcheck/releases): single binaries, unpacked anywhere on `PATH`. The pre-commit hook and the `workflow-lint` CI job use them; the hook fails a commit that stages a workflow or shell file when either is missing.
