const DEFAULT_MAX_ATTEMPTS = 24;
const DEFAULT_INTERVAL_MS = 10_000;

/** Signals that the live build never reported the stamp that was deployed. */
export class StampVerificationError extends Error {
  /**
   * @param {string} message - The failure description naming the expected and last reported stamp.
   */
  constructor(message) {
    super(message);
    this.name = "StampVerificationError";
  }
}

function isNonEmptyString(value) {
  return typeof value === "string" && value !== "";
}

function isStamp(body) {
  return (
    typeof body === "object" &&
    body !== null &&
    isNonEmptyString(body.version) &&
    isNonEmptyString(body.commit)
  );
}

function assertValidOptions({ baseUrl, expected, fetch, sleep, logger, maxAttempts, intervalMs }) {
  if (!isNonEmptyString(baseUrl)) {
    throw new TypeError("baseUrl must be a non-empty string.");
  }
  if (!isNonEmptyString(expected?.version) || !isNonEmptyString(expected.commit)) {
    throw new TypeError("expected must have non-empty string version and commit.");
  }
  if (typeof fetch !== "function") {
    throw new TypeError("fetch must be a function.");
  }
  if (typeof sleep !== "function") {
    throw new TypeError("sleep must be a function.");
  }
  if (typeof logger?.warn !== "function") {
    throw new TypeError("logger must have a warn function.");
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError("maxAttempts must be a positive integer.");
  }
  if (!Number.isFinite(intervalMs) || intervalMs < 0) {
    throw new RangeError("intervalMs must be a non-negative number.");
  }
}

async function fetchStamp({ url, fetch, headers, signal }) {
  const response = await fetch(url, { headers, signal });
  if (!response.ok) {
    throw new Error(`GET ${url} responded ${response.status}`);
  }
  return response.json();
}

/**
 * Polls the live `GET /api/version` until it reports the stamp that was just deployed.
 *
 * Request failures and malformed bodies are retried, since a deploy can take a moment to
 * propagate, but every attempt counts toward `maxAttempts` so the poll is bounded.
 *
 * @param {object} options - The verification options.
 * @param {string} options.baseUrl - The origin of the deployed Worker.
 * @param {{ version: string, commit: string }} options.expected - The stamp that was deployed.
 * @param {typeof fetch} options.fetch - The `fetch` implementation.
 * @param {(milliseconds: number) => Promise<void>} options.sleep - Waits between attempts.
 * @param {{ warn: (message: string, fields?: object) => void }} options.logger - Receives a
 *   warning for each failed attempt.
 * @param {number} [options.maxAttempts] - The most requests to make; defaults to 24.
 * @param {number} [options.intervalMs] - The wait between attempts; defaults to 10 seconds.
 * @param {{ clientId: string, clientSecret: string }} [options.accessCredentials] - A Cloudflare
 *   Access service token, sent when Access fronts the deployed origin.
 * @param {AbortSignal} [options.signal] - Cancels the in-flight request.
 * @returns {Promise<void>} Resolves once the live stamp equals `expected`.
 * @throws {TypeError} If a required option is missing or of the wrong type.
 * @throws {RangeError} If `maxAttempts` is not a positive integer or `intervalMs` is negative.
 * @throws {StampVerificationError} If the live stamp never matches within `maxAttempts`.
 */
export async function verifyStamp(options) {
  const {
    baseUrl,
    expected,
    fetch,
    sleep,
    logger,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    intervalMs = DEFAULT_INTERVAL_MS,
    accessCredentials,
    signal,
  } = options ?? {};
  assertValidOptions({ baseUrl, expected, fetch, sleep, logger, maxAttempts, intervalMs });

  const url = `${baseUrl.replace(/\/+$/, "")}/api/version`;
  const headers = accessCredentials
    ? {
        "CF-Access-Client-Id": accessCredentials.clientId,
        "CF-Access-Client-Secret": accessCredentials.clientSecret,
      }
    : {};
  let lastReported = "nothing";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const body = await fetchStamp({ url, fetch, headers, signal });
      if (!isStamp(body)) {
        lastReported = `malformed body ${JSON.stringify(body)}`;
      } else if (body.version === expected.version && body.commit === expected.commit) {
        return;
      } else {
        lastReported = `version=${body.version} commit=${body.commit}`;
      }
    } catch (error) {
      lastReported = `request failed: ${error.message}`;
    }
    logger.warn("deployed stamp not confirmed", { attempt, maxAttempts, lastReported });
    if (attempt < maxAttempts) {
      await sleep(intervalMs);
    }
  }

  throw new StampVerificationError(
    `Deployed stamp not confirmed after ${maxAttempts} attempts. ` +
      `Expected version=${expected.version} commit=${expected.commit}; last reported ${lastReported}.`,
  );
}
