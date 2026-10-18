import { jsonError } from "../http/json-error.js";

/** Request header naming the calling application. */
export const APPLICATION_HEADER = "X-Identity-Application";

/** Request header carrying the calling application's credential. */
export const CREDENTIAL_HEADER = "X-Identity-Credential";

/**
 * Maps each registered application name to the Worker secret holding its credential.
 *
 * @type {Readonly<Record<string, string>>}
 */
export const CREDENTIAL_SECRETS = Object.freeze({
  "Trainfree.Admin": "ADMIN_INTERNAL_KEY",
});

const encoder = new TextEncoder();

async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

// Hashing first makes both operands the same length, so the comparison leaks neither
// the secret's content nor its length.
async function isEqualInConstantTime(presented, expected) {
  const [left, right] = await Promise.all([digest(presented), digest(expected)]);
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

// Stands in for the secret when none is usable so every request pays for the same hashing.
const ABSENT_SECRET_PLACEHOLDER = "absent-secret-placeholder";

function assertValidCredentialSecrets(credentialSecrets) {
  const seen = new Set();
  for (const [application, secretName] of Object.entries(credentialSecrets)) {
    if (typeof secretName !== "string" || secretName === "") {
      throw new TypeError(`credentialSecrets["${application}"] must be a non-empty string.`);
    }
    if (seen.has(secretName)) {
      throw new TypeError("credentialSecrets must not map multiple applications to one secret.");
    }
    seen.add(secretName);
  }
}

function assertValidArguments(request, env, credentialSecrets) {
  if (!(request instanceof Request)) {
    throw new TypeError("request must be a Request.");
  }
  if (typeof env !== "object" || env === null) {
    throw new TypeError("env must be an object.");
  }
  if (typeof credentialSecrets !== "object" || credentialSecrets === null) {
    throw new TypeError("credentialSecrets must be an object.");
  }
  assertValidCredentialSecrets(credentialSecrets);
}

// Registration compares names with SQLite's NOCASE collation, which folds ASCII only.
function foldAsciiCase(text) {
  return text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

function findRegisteredApplication(credentialSecrets, application) {
  const folded = foldAsciiCase(application);
  return Object.keys(credentialSecrets).find((name) => foldAsciiCase(name) === folded);
}

function denied() {
  return { ok: false, response: jsonError(404, "Not found.") };
}

/**
 * Checks that a request names a registered application and presents that application's
 * credential, before any token is evaluated. Application names match ignoring ASCII case, as
 * registration does. Every failure is an indistinguishable `404`.
 *
 * @param {Request} request - The incoming request.
 * @param {Record<string, unknown>} env - The Worker environment holding the credential secrets.
 * @param {Readonly<Record<string, string>>} [credentialSecrets] - Application name to secret
 *   name; defaults to `CREDENTIAL_SECRETS`.
 * @returns {Promise<{ ok: true, application: string } | { ok: false, response: Response }>}
 *   The registered application name (as keyed in the map), or the `404` JSON response to return.
 * @throws {TypeError} If `request`, `env`, or `credentialSecrets` is not the expected type, or
 *   if a `credentialSecrets` value is not a non-empty string or two applications share a secret.
 */
export async function checkCredential(request, env, credentialSecrets = CREDENTIAL_SECRETS) {
  assertValidArguments(request, env, credentialSecrets);

  const presented = request.headers.get(CREDENTIAL_HEADER) ?? "";
  const application = findRegisteredApplication(
    credentialSecrets,
    request.headers.get(APPLICATION_HEADER) ?? "",
  );
  const secretName = application === undefined ? undefined : credentialSecrets[application];
  const expected = secretName === undefined ? undefined : env[secretName];

  const isUsable = typeof expected === "string" && expected !== "" && presented !== "";
  const isMatch = await isEqualInConstantTime(
    presented,
    isUsable ? expected : ABSENT_SECRET_PLACEHOLDER,
  );
  if (isUsable && isMatch) {
    return { ok: true, application };
  }
  return denied();
}
