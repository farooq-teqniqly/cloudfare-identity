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

function denied() {
  return { ok: false, response: jsonError(404, "Not found.") };
}

/**
 * Checks that a request names a registered application and presents that application's
 * credential, before any token is evaluated. Every failure is an indistinguishable `404`.
 *
 * @param {Request} request - The incoming request.
 * @param {Record<string, unknown>} env - The Worker environment holding the credential secrets.
 * @param {Readonly<Record<string, string>>} [credentialSecrets] - Application name to secret
 *   name; defaults to `CREDENTIAL_SECRETS`.
 * @returns {Promise<{ ok: true, application: string } | { ok: false, response: Response }>}
 *   The verified application name, or the `404` JSON response to return.
 * @throws {TypeError} If `request`, `env`, or `credentialSecrets` is not the expected type.
 */
export async function checkCredential(request, env, credentialSecrets = CREDENTIAL_SECRETS) {
  if (!(request instanceof Request)) {
    throw new TypeError("request must be a Request.");
  }
  if (typeof env !== "object" || env === null) {
    throw new TypeError("env must be an object.");
  }
  if (typeof credentialSecrets !== "object" || credentialSecrets === null) {
    throw new TypeError("credentialSecrets must be an object.");
  }

  const application = request.headers.get(APPLICATION_HEADER) ?? "";
  const presented = request.headers.get(CREDENTIAL_HEADER) ?? "";
  const secretName = Object.hasOwn(credentialSecrets, application)
    ? credentialSecrets[application]
    : undefined;
  const expected = secretName === undefined ? undefined : env[secretName];

  if (typeof expected !== "string" || expected === "" || presented === "") {
    return denied();
  }
  if (!(await isEqualInConstantTime(presented, expected))) {
    return denied();
  }
  return { ok: true, application };
}
