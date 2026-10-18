const SESSION_ID_BYTES = 16;

/**
 * Derives a one-way per-login identifier from the token's login nonce, so the raw claim never
 * reaches a response or telemetry. The nonce is not a documented-stable claim, so a missing or
 * unusable one yields no identifier instead of a failure.
 *
 * @param {unknown} nonce - The token's per-login claim.
 * @param {object} options - The injected dependencies.
 * @param {{ warn: (message: string, fields?: object) => void }} options.logger - Receives a
 *   warning when hashing fails.
 * @param {(data: Uint8Array) => Promise<ArrayBuffer>} [options.digest] - Hashes the nonce with
 *   SHA-256. Defaults to the platform's `crypto.subtle`.
 * @returns {Promise<string | undefined>} Thirty-two lowercase hex characters, or `undefined`
 *   when the nonce is absent or hashing fails.
 * @throws {TypeError} If `logger` has no `warn` function or `digest` is given and is not a
 *   function.
 */
export async function deriveSessionId(
  nonce,
  { logger, digest = (data) => crypto.subtle.digest("SHA-256", data) } = {},
) {
  if (typeof logger?.warn !== "function") {
    throw new TypeError("logger must have a warn function.");
  }
  if (typeof digest !== "function") {
    throw new TypeError("digest must be a function.");
  }
  if (typeof nonce !== "string" || nonce === "") {
    return undefined;
  }

  try {
    const hash = new Uint8Array(await digest(new TextEncoder().encode(nonce)));
    if (hash.length < SESSION_ID_BYTES) {
      throw new RangeError(`digest returned fewer than ${SESSION_ID_BYTES} bytes`);
    }
    return Array.from(hash.slice(0, SESSION_ID_BYTES), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  } catch (error) {
    logger.warn("session id could not be derived", { message: error?.message ?? String(error) });
    return undefined;
  }
}
