const CERTS_PATH = "/cdn-cgi/access/certs";
const FETCH_TIMEOUT_MS = 5000;
const FORCED_REFRESH_COOLDOWN_MS = 5000;
const INCOMPLETE_SET_CACHE_CONTROL = "public, max-age=60";
const IMPORT_ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

// A forced refresh is triggered by an untrusted input (a token's kid), so repeated unknown kids
// must not each cost an upstream fetch. The window runs from when the shared refresh settles,
// and every caller in it awaits that same outcome. Module scope so it holds across cache
// instances in one isolate.
const forcedRefreshes = new Map();

/** Raised when usable signing keys cannot be obtained from the cache or the key endpoint. */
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

function hasSelectableKeyId(key) {
  return (
    key !== null &&
    typeof key === "object" &&
    typeof key.kty === "string" &&
    typeof key.kid === "string" &&
    key.kid.length > 0
  );
}

// Drops keys that could never verify a token instead of rejecting the whole set, so one bad
// entry published beside a valid rotation key does not take the valid key offline.
async function sanitizeKeys(document) {
  if (!Array.isArray(document?.keys) || document.keys.length === 0) {
    return null;
  }
  const candidates = document.keys.filter(hasSelectableKeyId);
  const results = await Promise.allSettled(
    candidates.map((key) =>
      crypto.subtle.importKey("jwk", key, IMPORT_ALGORITHM, false, ["verify"]),
    ),
  );
  const keys = candidates.filter((_key, index) => results[index].status === "fulfilled");
  return keys.length === 0 ? null : { keys, isComplete: keys.length === document.keys.length };
}

function withCallerSignal(promise, signal) {
  if (signal === undefined) {
    return promise;
  }
  return new Promise((resolve, reject) => {
    const cancel = () =>
      reject(new KeyFetchError("Signing key request was canceled.", { cause: signal.reason }));
    if (signal.aborted) {
      cancel();
      return;
    }
    signal.addEventListener("abort", cancel, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

/**
 * Creates a cache of the team domain's published Access signing keys, stored in the Cache API
 * for the lifetime the key endpoint's own `Cache-Control` grants. Expired keys are never served.
 *
 * @param {object} options - The injected dependencies.
 * @param {typeof fetch} options.fetch - Performs the key request.
 * @param {{ match: Function, put: Function }} options.cache - The Cache API store, for example
 *   `caches.default`.
 * @param {() => number} options.now - Returns the current time in milliseconds.
 * @param {string} options.teamDomain - The team domain origin, for example
 *   `https://team.cloudflareaccess.com`.
 * @param {{ warn: (message: string, fields?: object) => void }} options.logger - Receives a
 *   warning when a cached key document is unusable.
 * @returns {{ getKeys: (options?: { signal?: AbortSignal, forceRefresh?: boolean }) =>
 *   Promise<object[]> }} The cache.
 * @throws {TypeError} If `fetch` or `now` is not a function, `cache` has no `match` and `put`
 *   functions, `teamDomain` is not a non-blank string, or `logger` has no `warn` function.
 */
export function createKeyCache({ fetch, cache, now, teamDomain, logger } = {}) {
  if (typeof fetch !== "function") {
    throw new TypeError("fetch must be a function.");
  }
  if (typeof cache?.match !== "function" || typeof cache?.put !== "function") {
    throw new TypeError("cache must have match and put functions.");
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
  const cacheKey = new Request(url);
  let inFlight;

  async function fetchAndStore() {
    const timeout = new AbortController();
    const timer = setTimeout(
      () => timeout.abort(new Error("key request timed out")),
      FETCH_TIMEOUT_MS,
    );
    try {
      const response = await fetch(url, { signal: timeout.signal });
      if (!response.ok) {
        throw new Error(`key endpoint responded ${response.status}`);
      }
      const sanitized = await sanitizeKeys(await response.json());
      if (sanitized === null) {
        throw new TypeError("key endpoint body has no usable keys");
      }
      const cacheControl = sanitized.isComplete
        ? (response.headers.get("Cache-Control") ?? "")
        : INCOMPLETE_SET_CACHE_CONTROL;
      await cache.put(
        cacheKey,
        new Response(JSON.stringify({ keys: sanitized.keys }), {
          headers: { "Content-Type": "application/json", "Cache-Control": cacheControl },
        }),
      );
      return sanitized.keys;
    } catch (error) {
      throw new KeyFetchError("Signing keys could not be fetched.", { cause: error });
    } finally {
      clearTimeout(timer);
    }
  }

  async function readCached() {
    try {
      const cached = await cache.match(cacheKey);
      const sanitized = cached === undefined ? null : await sanitizeKeys(await cached.json());
      if (cached !== undefined && sanitized === null) {
        logger.warn("cached signing keys are unusable", { url });
      }
      return sanitized?.keys;
    } catch (error) {
      logger.warn("cached signing keys could not be read", { message: error.message });
      return undefined;
    }
  }

  async function loadKeys() {
    return (await readCached()) ?? fetchAndStore();
  }

  function forcedRefresh() {
    const existing = forcedRefreshes.get(url);
    if (existing !== undefined && existing.expiresAt > now()) {
      return existing.promise;
    }
    const promise = fetchAndStore();
    const startCooldown = () =>
      forcedRefreshes.set(url, { promise, expiresAt: now() + FORCED_REFRESH_COOLDOWN_MS });
    promise.then(startCooldown, startCooldown);
    forcedRefreshes.set(url, { promise, expiresAt: Number.POSITIVE_INFINITY });
    return promise;
  }

  return {
    /**
     * Returns the signing keys from the Cache API, fetching them when none are cached. Cached
     * documents are re-validated on every hit. Concurrent callers share one fetch; a caller's
     * signal cancels only that caller's wait. Forced refreshes skip the cache and share one
     * outcome per key URL for five seconds after they settle.
     *
     * @param {{ signal?: AbortSignal, forceRefresh?: boolean }} [options] - `signal` cancels this
     *   caller's wait; `forceRefresh` bypasses the cache.
     * @returns {Promise<object[]>} The usable JSON Web Keys.
     * @throws {KeyFetchError} If no usable keys are cached or fetchable, or the signal aborts.
     */
    async getKeys({ signal, forceRefresh = false } = {}) {
      if (forceRefresh) {
        return withCallerSignal(forcedRefresh(), signal);
      }
      if (signal?.aborted) {
        return withCallerSignal(Promise.resolve([]), signal);
      }
      inFlight ??= loadKeys().finally(() => {
        inFlight = undefined;
      });
      return withCallerSignal(inFlight, signal);
    },
  };
}
