/**
 * @typedef {object} Config
 * @property {string} version - The deployed release tag, or `local` under local development.
 * @property {string} commit - The deployed abbreviated commit hash, or `local` under local
 *   development.
 */

const LOCAL_ENVIRONMENT = "local";

function isNonEmptyString(value) {
  return typeof value === "string" && value !== "";
}

/**
 * Reads service configuration from the Worker environment bindings.
 *
 * @param {Record<string, unknown>} env - The Worker `env` object.
 * @returns {Config} The validated configuration. When `ENVIRONMENT` is `local` and a stamp
 *   value is absent or empty, that field is `local`.
 * @throws {TypeError} If `env` is missing, or `VERSION` or `COMMIT` is not a non-empty string
 *   outside local development.
 */
export function loadConfig(env) {
  if (typeof env !== "object" || env === null) {
    throw new TypeError("env must be an object.");
  }

  const isLocal = env.ENVIRONMENT === LOCAL_ENVIRONMENT;
  const version = isLocal && !isNonEmptyString(env.VERSION) ? LOCAL_ENVIRONMENT : env.VERSION;
  const commit = isLocal && !isNonEmptyString(env.COMMIT) ? LOCAL_ENVIRONMENT : env.COMMIT;

  if (!isNonEmptyString(version)) {
    throw new TypeError("VERSION must be a non-empty string.");
  }
  if (!isNonEmptyString(commit)) {
    throw new TypeError("COMMIT must be a non-empty string.");
  }

  return { version, commit };
}
