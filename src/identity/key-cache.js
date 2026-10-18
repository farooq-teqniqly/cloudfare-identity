const CERTS_PATH = "/cdn-cgi/access/certs";
const FETCH_TIMEOUT_MS = 5000;
const FORCED_REFRESH_COOLDOWN_MS = 5000;
const DEFAULT_MAX_AGE_SECONDS = 60;
const NON_CACHEABLE_PATTERN = /\b(?:no-store|no-cache|private)\b/;
const IMPORT_ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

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

// Returns the seconds to keep the keys for, or null when the endpoint forbids storing them. An
// incomplete set is never kept longer than the default, so a rotated-in key that failed to
// import is retried soon.
function storedLifetimeSeconds(upstream, ageHeader, isComplete) {
  const directives = (upstream ?? "").toLowerCase();
  if (NON_CACHEABLE_PATTERN.test(directives)) {
    return null;
  }
  const maxAge = /(?:^|,)\s*max-age="?(\d+)"?\s*(?:,|$)/.exec(directives);
  const age = /^\d+$/.test(ageHeader ?? "") ? Number(ageHeader) : 0;
  const lifetime = maxAge === null ? DEFAULT_MAX_AGE_SECONDS : Number(maxAge[1]);
  const seconds = Math.max(0, lifetime - age);
  return isComplete ? seconds : Math.min(seconds, DEFAULT_MAX_AGE_SECONDS);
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
  let networkRefresh;
  let lastForced;
  let lastWrite = Promise.resolve();
  let unstoredKeys;

  async function loadFromEndpoint(signal) {
    const response = await fetch(url, { signal });
    if (!response.ok) {
      throw new Error(`key endpoint responded ${response.status}`);
    }
    const sanitized = await sanitizeKeys(await response.json());
    if (sanitized === null) {
      throw new TypeError("key endpoint body has no usable keys");
    }
    const lifetime = storedLifetimeSeconds(
      response.headers.get("Cache-Control"),
      response.headers.get("Age"),
      sanitized.isComplete,
    );
    if (!signal.aborted) {
      // Non-cacheable keys are bounded by the forced-refresh cooldown alone; cacheable keys
      // whose write fails must also not outlive the lifetime the response granted.
      unstoredKeys = {
        keys: sanitized.keys,
        expiresAt: lifetime === null ? Infinity : now() + lifetime * 1000,
      };
    }
    if (
      lifetime !== null &&
      (await storeKeys(sanitized.keys, `public, max-age=${lifetime}`, signal))
    ) {
      unstoredKeys = undefined;
    }
    return sanitized.keys;
  }

  // Writes are chained so a write abandoned by a timeout cannot land after, and overwrite, the
  // write of a later load; a load abandoned before its turn skips its write.
  async function storeKeys(keys, cacheControl, signal) {
    const write = lastWrite.then(async () => {
      if (signal.aborted) {
        return false;
      }
      await cache.put(
        cacheKey,
        new Response(JSON.stringify({ keys }), {
          headers: { "Content-Type": "application/json", "Cache-Control": cacheControl },
        }),
      );
      return true;
    });
    lastWrite = write.catch(() => false);
    try {
      return await write;
    } catch (error) {
      logger.warn("signing keys could not be cached", { message: error.message });
      return false;
    }
  }

  // The deadline covers the whole load, not just the fetch, so a stalled import or cache write
  // cannot leave every caller sharing this promise waiting forever.
  async function fetchAndStore() {
    const timeout = new AbortController();
    let timer;
    const deadline = new Promise((_resolve, reject) => {
      timer = setTimeout(() => {
        const reason = new Error("key request timed out");
        timeout.abort(reason);
        reject(reason);
      }, FETCH_TIMEOUT_MS);
    });
    const work = loadFromEndpoint(timeout.signal);
    work.catch(() => {});
    try {
      return await Promise.race([work, deadline]);
    } catch (error) {
      throw new KeyFetchError("Signing keys could not be fetched.", { cause: error });
    } finally {
      clearTimeout(timer);
    }
  }

  // Ordinary loads and forced refreshes share one network refresh per instance, so two writers
  // can never race to leave an older response in the cache.
  function sharedNetworkRefresh() {
    networkRefresh ??= fetchAndStore().finally(() => {
      networkRefresh = undefined;
    });
    return networkRefresh;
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
    return (await readCached()) ?? sharedNetworkRefresh();
  }

  // A forced refresh is triggered by an untrusted input (a token's kid), so repeated unknown
  // kids must not each cost an upstream fetch. Inside the cooldown a failure is repeated and a
  // success falls back to the cache, which never yields expired or superseded keys.
  async function forcedRefresh() {
    if (lastForced !== undefined && now() < lastForced.until) {
      if (lastForced.error !== undefined) {
        throw lastForced.error;
      }
      return unstoredKeys !== undefined && now() < unstoredKeys.expiresAt
        ? unstoredKeys.keys
        : loadKeys();
    }
    try {
      const keys = await sharedNetworkRefresh();
      lastForced = { until: now() + FORCED_REFRESH_COOLDOWN_MS };
      return keys;
    } catch (error) {
      lastForced = { until: now() + FORCED_REFRESH_COOLDOWN_MS, error };
      throw error;
    }
  }

  return {
    /**
     * Returns the signing keys from the Cache API, fetching them when none are cached. Cached
     * documents are re-validated on every hit. Concurrent callers share one fetch; a caller's
     * signal cancels only that caller's wait. Forced refreshes skip the cache and, for
     * five seconds after one settles, repeat its failure or fall back to the cache.
     *
     * @param {{ signal?: AbortSignal, forceRefresh?: boolean }} [options] - `signal` cancels this
     *   caller's wait; `forceRefresh` bypasses the cache.
     * @returns {Promise<object[]>} The usable JSON Web Keys.
     * @throws {KeyFetchError} If no usable keys are cached or fetchable, or the signal aborts.
     */
    async getKeys({ signal, forceRefresh = false } = {}) {
      if (signal?.aborted) {
        return withCallerSignal(Promise.resolve([]), signal);
      }
      if (forceRefresh) {
        return withCallerSignal(forcedRefresh(), signal);
      }
      inFlight ??= loadKeys().finally(() => {
        inFlight = undefined;
      });
      return withCallerSignal(inFlight, signal);
    },
  };
}
