import { StampVerificationError, verifyStamp } from "./verify-stamp.js";

function assertValidDependencies({ env, fetch, sleep, logger }) {
  if (typeof env !== "object" || env === null) {
    throw new TypeError("env must be an object.");
  }
  if (typeof fetch !== "function") {
    throw new TypeError("fetch must be a function.");
  }
  if (typeof sleep !== "function") {
    throw new TypeError("sleep must be a function.");
  }
  if (
    typeof logger?.info !== "function" ||
    typeof logger.warn !== "function" ||
    typeof logger.error !== "function"
  ) {
    throw new TypeError("logger must have info, warn, and error functions.");
  }
}

/**
 * Verifies the live build stamp from environment variables, for use as a pipeline step.
 *
 * @param {object} options - The runner options.
 * @param {Record<string, string | undefined>} options.env - Holds `BASE_URL`,
 *   `EXPECTED_VERSION`, `EXPECTED_COMMIT`, and optionally both `CF_ACCESS_CLIENT_ID` and
 *   `CF_ACCESS_CLIENT_SECRET`.
 * @param {typeof fetch} options.fetch - The `fetch` implementation.
 * @param {(milliseconds: number) => Promise<void>} options.sleep - Waits between attempts.
 * @param {{ info: Function, warn: Function, error: Function }} options.logger - Receives
 *   progress and the failure message.
 * @returns {Promise<number>} The process exit code: `0` when the stamp is confirmed, `1` otherwise.
 * @throws {TypeError} If `env`, `fetch`, `sleep`, or `logger` is missing or of the wrong type.
 */
export async function runVerifyStamp(options) {
  const { env, fetch, sleep, logger } = options ?? {};
  assertValidDependencies({ env, fetch, sleep, logger });

  for (const variable of ["BASE_URL", "EXPECTED_VERSION", "EXPECTED_COMMIT"]) {
    if (!env[variable]) {
      logger.error(`${variable} is not set.`);
      return 1;
    }
  }
  if (Boolean(env.CF_ACCESS_CLIENT_ID) !== Boolean(env.CF_ACCESS_CLIENT_SECRET)) {
    logger.error("CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET must be set together.");
    return 1;
  }

  const expected = { version: env.EXPECTED_VERSION, commit: env.EXPECTED_COMMIT };
  const accessCredentials = env.CF_ACCESS_CLIENT_ID
    ? { clientId: env.CF_ACCESS_CLIENT_ID, clientSecret: env.CF_ACCESS_CLIENT_SECRET }
    : undefined;

  try {
    await verifyStamp({
      baseUrl: env.BASE_URL,
      expected,
      fetch,
      sleep,
      logger,
      accessCredentials,
    });
    logger.info(`Live build confirmed: ${expected.version} at ${expected.commit}.`);
    return 0;
  } catch (error) {
    if (!(error instanceof StampVerificationError)) {
      throw error;
    }
    logger.error(error.message);
    return 1;
  }
}
