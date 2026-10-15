/**
 * @typedef {object} Config
 * @property {string} build - The deployed build stamp.
 */

/**
 * Reads service configuration from the Worker environment bindings.
 *
 * @param {Record<string, unknown>} env - The Worker `env` object.
 * @returns {Config} The validated configuration.
 * @throws {TypeError} If `env` is missing or `BUILD_STAMP` is not a non-empty string.
 */
export function loadConfig(env) {
  if (typeof env !== "object" || env === null) {
    throw new TypeError("env must be an object.");
  }
  if (typeof env.BUILD_STAMP !== "string" || env.BUILD_STAMP === "") {
    throw new TypeError("BUILD_STAMP must be a non-empty string.");
  }

  return { build: env.BUILD_STAMP };
}
