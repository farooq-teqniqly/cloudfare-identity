import { jsonError } from "../http/json-error.js";
import { checkCredential, CREDENTIAL_SECRETS } from "./credential-gate.js";
import { extractAccessIdentity } from "./provider.js";
import { deriveSessionId } from "./session-id.js";

const DATA_STORE_TIMEOUT_MS = 5000;
const USER_TOKEN_HEADER = "X-Identity-Token";
const ACCESS_COOKIE_PATTERN = /(?:^|;\s*)CF_Authorization=([^;]+)/;

// Thrown inside the handler so one catch can log and convert every data store failure to a 503.
class DataStoreError extends Error {}

// Access replaces the caller's CF_Authorization cookie with its own token for this application, so
// the end user's token travels in a header Access leaves alone. The cookie is the fallback for
// local development, where no Access sits in front.
function readAccessToken(request) {
  const headerToken = request.headers.get(USER_TOKEN_HEADER);
  if (headerToken) {
    return headerToken;
  }
  return ACCESS_COOKIE_PATTERN.exec(request.headers.get("Cookie") ?? "")?.[1];
}

// D1 can stall without rejecting, so every query races a deadline.
async function queryDataStore(run) {
  let timer;
  const deadline = new Promise((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("data store request timed out")),
      DATA_STORE_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([run(), deadline]);
  } catch (error) {
    throw new DataStoreError("Data store lookup failed.", { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

function findApplication(db, name) {
  return queryDataStore(() =>
    db.prepare("SELECT id, audience FROM applications WHERE name = ?").bind(name).first(),
  );
}

// Matches the login on provider name and identifier together and reads the role fresh on every
// call: a role change must take effect immediately, and the identifier alone could belong to
// another provider's login.
function findRole(db, { applicationId, providerName, providerIdentifier }) {
  return queryDataStore(() =>
    db
      .prepare(
        `SELECT l.user_id AS user_id, r.name AS role
         FROM logins l
         JOIN access x ON x.user_id = l.user_id AND x.application_id = ?
         JOIN roles r ON r.id = x.role_id AND r.application_id = x.application_id
         WHERE l.provider_name = ? AND l.provider_identifier = ?`,
      )
      .bind(applicationId, providerName, providerIdentifier)
      .first(),
  );
}

function assertValidArguments(request, env) {
  if (!(request instanceof Request)) {
    throw new TypeError("request must be a Request.");
  }
  if (typeof env !== "object" || env === null) {
    throw new TypeError("env must be an object.");
  }
  if (typeof env.DB?.prepare !== "function") {
    throw new TypeError("env.DB must be a D1 database with a prepare function.");
  }
}

/**
 * Creates the handler for `GET /v1/identity`.
 *
 * @param {object} options - The injected dependencies.
 * @param {{ verify: Function }} options.verifier - Verifies the Access token for an audience.
 * @param {{ warn: (message: string, fields?: object) => void }} options.logger - Receives a
 *   warning for every refused token, data store failure, and underivable session id.
 * @param {Readonly<Record<string, string>>} [options.credentialSecrets] - Application name to
 *   the Worker secret holding its credential; defaults to `CREDENTIAL_SECRETS`.
 * @param {(data: Uint8Array) => Promise<ArrayBuffer>} [options.digest] - Hashes the login
 *   nonce into the session id; defaults to the platform's SHA-256.
 * @returns {{ handle: (request: Request, env: Record<string, unknown>) => Promise<Response> }}
 *   The handler.
 * @throws {TypeError} If `verifier` has no `verify` function or `logger` has no `warn` function.
 */
export function createIdentityHandler({
  verifier,
  logger,
  credentialSecrets = CREDENTIAL_SECRETS,
  digest,
} = {}) {
  if (typeof verifier?.verify !== "function") {
    throw new TypeError("verifier must have a verify function.");
  }
  if (typeof logger?.warn !== "function") {
    throw new TypeError("logger must have a warn function.");
  }

  async function resolve(request, env, application) {
    const registered = await findApplication(env.DB, application);
    if (registered === null) {
      return jsonError(404, "Not found.");
    }

    const verified = await verifier.verify(readAccessToken(request), registered.audience);
    if (!verified.ok) {
      return verified.response;
    }

    let identity;
    try {
      identity = extractAccessIdentity(verified.claims);
    } catch (error) {
      logger.warn("token refused", { reason: error.message });
      return jsonError(401, "Unauthorized.");
    }

    const found = await findRole(env.DB, { applicationId: registered.id, ...identity });
    if (found === null) {
      return jsonError(403, "Forbidden.");
    }

    const sessionId = await deriveSessionId(verified.claims.identity_nonce, { logger, digest });
    return Response.json({
      email: identity.providerIdentifier,
      userId: found.user_id,
      role: found.role,
      ...(sessionId === undefined ? {} : { sessionId }),
    });
  }

  return {
    /**
     * Authenticates the calling application and the end user, then resolves the login to the
     * user and the role held in the calling application. The role is read fresh on every call.
     * The end user's token is read from the `X-Identity-Token` header, falling back to the
     * `CF_Authorization` cookie.
     *
     * @param {Request} request - The incoming request.
     * @param {Record<string, unknown>} env - The Worker environment: the `DB` binding and the
     *   credential secrets.
     * @returns {Promise<Response>} `200` with `{ email, userId, role }` and, when the token
     *   carries a per-login identifier, `sessionId`; otherwise a JSON error: `404` when the
     *   application is not identified, `401` when the token is refused, `403` when the login
     *   has no role in the application, `503` when signing keys or the data store fail.
     * @throws {TypeError} If `request` is not a `Request`, `env` is not an object, or `env.DB`
     *   is not a D1 database.
     */
    async handle(request, env) {
      assertValidArguments(request, env);

      const gate = await checkCredential(request, env, credentialSecrets);
      if (!gate.ok) {
        return gate.response;
      }

      try {
        return await resolve(request, env, gate.application);
      } catch (error) {
        if (error instanceof DataStoreError) {
          logger.warn("data store lookup failed", { message: error.cause.message });
          return jsonError(503, "Service unavailable.");
        }
        throw error;
      }
    },
  };
}
