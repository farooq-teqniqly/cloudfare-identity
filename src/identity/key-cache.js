const CERTS_PATH = "/cdn-cgi/access/certs";
const DEFAULT_LIFETIME_MS = 60_000;
const FETCH_TIMEOUT_MS = 5000;
const MAX_AGE_PATTERN = /(?:^|[\s,])max-age=(\d+)/i;

/** Raised when the signing keys cannot be fetched and none are cached. */
export class KeyFetchError extends Error {
  /**
   * @param {string} message - What failed.
   * @param {{ cause?: unknown }} [options] - The underlying failure, if any.
   */
  constructor(message, options) {
    super(message, options);
    this.name = "KeyFetchError";
  }
}

function lifetimeOf(response) {
  const match = MAX_AGE_PATTERN.exec(response.headers.get("Cache-Control") ?? "");
  return match === null ? DEFAULT_LIFETIME_MS : Number(match[1]) * 1000;
}

async function fetchKeys(fetch, url, signal) {
  const timeout = new AbortController();
  const timer = setTimeout(
    () => timeout.abort(new Error("key request timed out")),
    FETCH_TIMEOUT_MS,
  );
  try {
    const response = await fetch(url, {
      signal: signal === undefined ? timeout.signal : AbortSignal.any([signal, timeout.signal]),
    });
    if (!response.ok) {
      throw new Error(`key endpoint responded ${response.status}`);
    }
    const { keys } = await response.json();
    if (!Array.isArray(keys)) {
      throw new TypeError("key endpoint body has no keys array");
    }
    return { keys, lifetime: lifetimeOf(response) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Creates a cache of the team domain's published Access signing keys. Keys are reused for the
 * lifetime the key endpoint's own `Cache-Control: max-age` grants, or 60 seconds if it grants
 * none.
 *
 * @param {object} options - The injected dependencies.
 * @param {typeof fetch} options.fetch - Performs the key request.
 * @param {() => number} options.now - Returns the current time in milliseconds.
 * @param {string} options.teamDomain - The team domain origin, for example
 *   `https://team.cloudflareaccess.com`.
 * @param {{ warn: (message: string, fields?: object) => void }} options.logger - Receives a
 *   warning when expired keys are served because a refresh failed.
 * @returns {{ getKeys: (options?: { signal?: AbortSignal }) => Promise<object[]> }} The cache.
 * @throws {TypeError} If `fetch` or `now` is not a function, `teamDomain` is not a non-blank
 *   string, or `logger` has no `warn` function.
 */
export function createKeyCache({ fetch, now, teamDomain, logger } = {}) {
  if (typeof fetch !== "function") {
    throw new TypeError("fetch must be a function.");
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

  const url = `${teamDomain}${CERTS_PATH}`;
  let cached;
  let inFlight;

  async function refresh(signal) {
    try {
      const { keys, lifetime } = await fetchKeys(fetch, url, signal);
      cached = { keys, expiresAt: now() + lifetime };
      return keys;
    } catch (error) {
      if (cached === undefined) {
        throw new KeyFetchError("Signing keys could not be fetched.", { cause: error });
      }
      logger.warn("serving expired signing keys", { message: error.message });
      return cached.keys;
    } finally {
      inFlight = undefined;
    }
  }

  return {
    /**
     * Returns the signing keys, fetching them only when none are cached or the cache expired.
     * Concurrent callers share one fetch, which is cancelled by the first caller's signal or
     * after five seconds. If a refresh fails, the expired keys are served and a warning is
     * logged.
     *
     * @param {{ signal?: AbortSignal }} [options] - Cancels the key request.
     * @returns {Promise<object[]>} The JSON Web Keys.
     * @throws {KeyFetchError} If the keys cannot be fetched and none are cached.
     */
    async getKeys({ signal } = {}) {
      if (cached !== undefined && now() < cached.expiresAt) {
        return cached.keys;
      }
      inFlight ??= refresh(signal);
      return inFlight;
    },
  };
}
