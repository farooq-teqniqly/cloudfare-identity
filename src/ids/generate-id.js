/**
 * Prefixes of the identifiers the schema accepts, one per entity.
 */
export const ID_PREFIXES = Object.freeze({
  application: "APP",
  role: "ROL",
  user: "USR",
});

// Crockford base32 without I, L, O, U, matching the schema's CHECK on identifiers.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const SUFFIX_LENGTH = 6;
const PREFIX_PATTERN = /^[A-Z]{3}$/;

/**
 * Generates a ten-character identifier such as `APP-7K3M9Q` that satisfies the schema.
 *
 * @param {string} prefix - A three-letter uppercase prefix, normally a value of `ID_PREFIXES`.
 * @param {object} [options] - Optional overrides.
 * @param {(bytes: Uint8Array) => Uint8Array} [options.getRandomValues] - Fills the array with
 *   random bytes. Defaults to the platform's cryptographic source.
 * @returns {string} The new identifier.
 * @throws {TypeError} If `prefix` is not three uppercase letters, or `getRandomValues` is
 *   given and is not a function.
 */
export function generateId(prefix, options = {}) {
  if (typeof prefix !== "string" || !PREFIX_PATTERN.test(prefix)) {
    throw new TypeError("prefix must be three uppercase letters.");
  }
  const { getRandomValues = (bytes) => crypto.getRandomValues(bytes) } = options ?? {};
  if (typeof getRandomValues !== "function") {
    throw new TypeError("getRandomValues must be a function.");
  }

  const bytes = getRandomValues(new Uint8Array(SUFFIX_LENGTH));
  // 256 is a multiple of 32, so masking to five bits keeps the distribution uniform.
  const suffix = Array.from(bytes, (byte) => ALPHABET[byte & 31]).join("");
  return `${prefix}-${suffix}`;
}
