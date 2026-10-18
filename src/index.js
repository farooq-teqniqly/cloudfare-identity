import { loadConfig } from "./config/config.js";
import { jsonError } from "./http/json-error.js";
import { createIdentityHandler } from "./identity/identity-handler.js";
import { createKeyCache } from "./identity/key-cache.js";
import { createTokenVerifier } from "./identity/token-verifier.js";
import { handleVersion } from "./version/version-handler.js";

const TEAM_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;

function teamDomainFor(env) {
  const name = env.ACCESS_TEAM_DOMAIN;
  if (typeof name !== "string" || !TEAM_NAME_PATTERN.test(name)) {
    throw new TypeError("ACCESS_TEAM_DOMAIN must be a valid team name.");
  }
  return `https://${name.toLowerCase()}.cloudflareaccess.com`;
}

function methodNotAllowed() {
  const response = jsonError(405, "Method not allowed.");
  response.headers.set("Allow", "GET");
  return response;
}

/**
 * Creates the Worker handler with its dependencies supplied.
 *
 * @param {object} [options] - The injected dependencies.
 * @param {{ warn: (message: string, fields?: object) => void }} [options.logger] - Defaults to
 *   `console`.
 * @param {typeof fetch} [options.fetch] - Fetches the Access signing keys; defaults to the
 *   platform `fetch`.
 * @param {{ match: Function, put: Function }} [options.cache] - Stores the signing keys;
 *   defaults to `caches.default`.
 * @param {() => number} [options.now] - Returns the current time in milliseconds; defaults to
 *   `Date.now`.
 * @returns {{ fetch: (request: Request, env: Record<string, unknown>) => Promise<Response> }}
 *   The Worker module handler.
 * @throws {TypeError} If `logger` has no `warn` function, `fetch` or `now` is not a function,
 *   or `cache` has no `match` and `put` functions.
 */
export function createWorker({
  logger = console,
  fetch = (...args) => globalThis.fetch(...args),
  cache,
  now = Date.now,
} = {}) {
  if (typeof logger?.warn !== "function") {
    throw new TypeError("logger must have a warn function.");
  }
  if (typeof fetch !== "function") {
    throw new TypeError("fetch must be a function.");
  }
  if (
    cache !== undefined &&
    (typeof cache?.match !== "function" || typeof cache.put !== "function")
  ) {
    throw new TypeError("cache must have match and put functions.");
  }
  if (typeof now !== "function") {
    throw new TypeError("now must be a function.");
  }

  // Held per team domain so the key cache's in-flight and cooldown state outlives one request.
  const identityHandlers = new Map();

  function identityHandlerFor(teamDomain) {
    if (!identityHandlers.has(teamDomain)) {
      const keyCache = createKeyCache({
        fetch,
        cache: cache ?? globalThis.caches.default,
        now,
        teamDomain,
        logger,
      });
      identityHandlers.set(
        teamDomain,
        createIdentityHandler({
          verifier: createTokenVerifier({ keyCache, now, teamDomain, logger }),
          logger,
        }),
      );
    }
    return identityHandlers.get(teamDomain);
  }

  async function routeIdentity(request, env) {
    if (request.method !== "GET") {
      return methodNotAllowed();
    }

    let handler;
    try {
      handler = identityHandlerFor(teamDomainFor(env));
    } catch (error) {
      logger.warn("invalid worker configuration", { message: error.message });
      return jsonError(503, "Service is not configured.");
    }

    try {
      return await handler.handle(request, env);
    } catch (error) {
      logger.warn("identity request failed", { message: error.message, stack: error.stack });
      return jsonError(503, "Service unavailable.");
    }
  }

  function routeVersion(request, env) {
    if (request.method !== "GET") {
      return methodNotAllowed();
    }

    try {
      return handleVersion(loadConfig(env));
    } catch (error) {
      logger.warn("invalid worker configuration", { message: error.message });
      return jsonError(503, "Service is not configured.");
    }
  }

  function route(request, env) {
    const { pathname } = new URL(request.url);
    switch (pathname) {
      case "/api/version":
        return routeVersion(request, env);
      case "/v1/identity":
        return routeIdentity(request, env);
      default:
        return jsonError(404, "Not found.");
    }
  }

  return {
    /**
     * Routes requests to their handlers.
     *
     * @param {Request} request - The incoming request.
     * @param {Record<string, unknown>} env - The Worker environment bindings.
     * @returns {Promise<Response>} The response; misconfiguration yields a JSON `503`.
     */
    async fetch(request, env) {
      const response = await route(request, env);
      response.headers.set("Cache-Control", "no-store");
      return response;
    },
  };
}

export default createWorker();
