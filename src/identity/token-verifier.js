import { jsonError } from "../http/json-error.js";
import { KeyFetchError } from "./key-cache.js";

const SUPPORTED_ALGORITHM = "RS256";
const IMPORT_ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

// Thrown inside the verifier so one catch can log and convert every rejection to a 401.
class TokenRejectedError extends Error {}

function reject(reason) {
  throw new TokenRejectedError(reason);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function decodeSegment(segment) {
  // Buffer is absent from the Workers runtime unless nodejs_compat is on, so decode with atob.
  if (!BASE64URL_PATTERN.test(segment) || segment.length % 4 === 1) {
    reject("segment is not canonical base64url");
  }
  const base64 = segment.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return Uint8Array.from(binary, (character) => character.codePointAt(0));
}

function decodeJson(segment, name) {
  let value;
  try {
    value = JSON.parse(decoder.decode(decodeSegment(segment)));
  } catch (error) {
    throw new TokenRejectedError(`${name} is not valid JSON`, { cause: error });
  }
  if (!isPlainObject(value)) {
    reject(`${name} is not an object`);
  }
  return value;
}

function parseToken(token) {
  if (typeof token !== "string") {
    reject("token is missing");
  }
  const segments = token.split(".");
  if (segments.length !== 3) {
    reject("token is not three segments");
  }
  const [encodedHeader, encodedPayload, encodedSignature] = segments;
  return {
    header: decodeJson(encodedHeader, "header"),
    claims: decodeJson(encodedPayload, "payload"),
    signingInput: encoder.encode(`${encodedHeader}.${encodedPayload}`),
    signature: decodeSegment(encodedSignature),
  };
}

function assertHeader(header) {
  if (header.alg !== SUPPORTED_ALGORITHM) {
    reject("unsupported algorithm");
  }
  if (typeof header.kid !== "string") {
    reject("token has no key id");
  }
}

function findKey(keys, kid) {
  return keys.find((key) => key.kid === kid && key.kty === "RSA");
}

async function assertSignature({ signingInput, signature }, jwk) {
  const key = await crypto.subtle.importKey("jwk", jwk, IMPORT_ALGORITHM, false, ["verify"]);
  const isValid = await crypto.subtle.verify(IMPORT_ALGORITHM, key, signature, signingInput);
  if (!isValid) {
    reject("signature does not verify");
  }
}

// A cached key set can predate an Access key rotation, so an unknown kid earns one forced
// refresh; the key cache rate-limits those refreshes.
async function findSigningKey(keyCache, kid, signal) {
  const cachedMatch = findKey(await keyCache.getKeys({ signal }), kid);
  if (cachedMatch !== undefined) {
    return cachedMatch;
  }
  const refreshedMatch = findKey(await keyCache.getKeys({ signal, forceRefresh: true }), kid);
  if (refreshedMatch === undefined) {
    reject("no signing key matches the token");
  }
  return refreshedMatch;
}

function assertClaims(claims, { teamDomain, audience, nowSeconds }) {
  if (claims.iss !== teamDomain) {
    reject("issuer does not match the team domain");
  }
  if (typeof claims.exp !== "number" || claims.exp <= nowSeconds) {
    reject("token is expired or has no expiry");
  }
  if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf > nowSeconds)) {
    reject("token is not yet valid");
  }
  if (!Array.isArray(claims.aud) || !claims.aud.includes(audience)) {
    reject("audience does not include the calling application");
  }
}

/**
 * Creates a verifier for Cloudflare Access tokens.
 *
 * @param {object} options - The injected dependencies.
 * @param {{ getKeys: (options?: { signal?: AbortSignal, forceRefresh?: boolean }) =>
 *   Promise<object[]> }} options.keyCache -
 *   Supplies the team domain's signing keys.
 * @param {() => number} options.now - Returns the current time in milliseconds.
 * @param {string} options.teamDomain - The team domain origin; the token issuer must equal it.
 * @param {{ warn: (message: string, fields?: object) => void }} options.logger - Receives a
 *   warning for every refused token and key failure.
 * @returns {{ verify: Function }} The verifier.
 * @throws {TypeError} If `keyCache` has no `getKeys` function, `now` is not a function,
 *   `teamDomain` is not a non-blank string, or `logger` has no `warn` function.
 */
export function createTokenVerifier({ keyCache, now, teamDomain, logger } = {}) {
  if (typeof keyCache?.getKeys !== "function") {
    throw new TypeError("keyCache must have a getKeys function.");
  }
  if (typeof now !== "function") {
    throw new TypeError("now must be a function.");
  }
  if (typeof teamDomain !== "string" || teamDomain.trim() === "") {
    throw new TypeError("teamDomain must be a non-blank string.");
  }
  if (typeof logger?.warn !== "function") {
    throw new TypeError("logger must have a warn function.");
  }

  return {
    /**
     * Verifies a token's signature, issuer, expiry, and that the calling application's audience
     * is a member of its `aud` claim.
     *
     * @param {string | null | undefined} token - The raw token; a missing token is refused.
     * @param {string} audience - The calling application's audience.
     * @param {{ signal?: AbortSignal }} [options] - Cancels the key request.
     * @returns {Promise<{ ok: true, claims: object } | { ok: false, response: Response }>} The
     *   verified claims, or the JSON response to return: `401` when the token is refused and
     *   `503` when the signing keys cannot be fetched.
     * @throws {TypeError} If `audience` is not a non-blank string.
     */
    async verify(token, audience, { signal } = {}) {
      if (typeof audience !== "string" || audience.trim() === "") {
        throw new TypeError("audience must be a non-blank string.");
      }

      try {
        const parsed = parseToken(token);
        assertHeader(parsed.header);
        await assertSignature(parsed, await findSigningKey(keyCache, parsed.header.kid, signal));
        assertClaims(parsed.claims, { teamDomain, audience, nowSeconds: now() / 1000 });
        return { ok: true, claims: parsed.claims };
      } catch (error) {
        if (error instanceof TokenRejectedError) {
          logger.warn("token refused", { reason: error.message });
          return { ok: false, response: jsonError(401, "Unauthorized.") };
        }
        if (error instanceof KeyFetchError) {
          logger.warn("signing keys unavailable", { message: error.message });
          return { ok: false, response: jsonError(503, "Service unavailable.") };
        }
        throw error;
      }
    },
  };
}
