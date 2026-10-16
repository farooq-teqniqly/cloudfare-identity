import { createD1Client } from "./cloudflare-d1-client.js";
import { provisionDatabase } from "./provision-database.js";

const DATABASE_NAME = "cloudfare-identity";

/**
 * Provisions the identity D1 database and reports its identifier.
 *
 * @param {{ env: Record<string, string | undefined>, fetch: typeof fetch,
 *   logger: { info: (message: string) => void, error: (message: string) => void } }} options -
 *   The environment holding `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, `fetch`, and
 *   the logger.
 * @returns {Promise<number>} The process exit code: `0` on success, `1` on any failure.
 * @throws {TypeError} If `env` is not an object, `fetch` is not a function, or `logger` lacks
 *   `info` or `error`.
 */
export async function runProvision(options) {
  const { env, fetch, logger } = options ?? {};
  if (typeof env !== "object" || env === null) {
    throw new TypeError("env must be an object.");
  }
  if (typeof fetch !== "function") {
    throw new TypeError("fetch must be a function.");
  }
  if (typeof logger?.info !== "function" || typeof logger.error !== "function") {
    throw new TypeError("logger must have info and error functions.");
  }

  for (const variable of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]) {
    if (!env[variable]) {
      logger.error(`${variable} is not set.`);
      return 1;
    }
  }

  try {
    const client = createD1Client({
      accountId: env.CLOUDFLARE_ACCOUNT_ID,
      apiToken: env.CLOUDFLARE_API_TOKEN,
      fetch,
    });
    const { id, created } = await provisionDatabase({ client, name: DATABASE_NAME });
    logger.info(
      `${created ? "Created" : "Found existing"} D1 database ${DATABASE_NAME}: ${id}. ` +
        "Set database_id in wrangler.jsonc to this value.",
    );
    return 0;
  } catch (error) {
    logger.error(error.message);
    return 1;
  }
}
