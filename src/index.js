import { loadConfig } from "./config/config.js";
import { jsonError } from "./http/json-error.js";
import { handleVersion } from "./version/version-handler.js";

/**
 * Creates the Worker handler with its logger supplied.
 *
 * @param {{ logger?: { warn: (message: string, fields?: object) => void } }} [options] - The
 *   injected dependencies; `logger` defaults to `console`.
 * @returns {{ fetch: (request: Request, env: Record<string, unknown>) => Promise<Response> }}
 *   The Worker module handler.
 * @throws {TypeError} If `options.logger` has no `warn` function.
 */
export function createWorker({ logger = console } = {}) {
  if (typeof logger?.warn !== "function") {
    throw new TypeError("logger must have a warn function.");
  }

  function route(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname !== "/api/version") {
      return jsonError(404, "Not found.");
    }
    if (request.method !== "GET") {
      const response = jsonError(405, "Method not allowed.");
      response.headers.set("Allow", "GET");
      return response;
    }

    try {
      return handleVersion(loadConfig(env));
    } catch (error) {
      logger.warn("invalid worker configuration", { message: error.message });
      return jsonError(503, "Service is not configured.");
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
      const response = route(request, env);
      response.headers.set("Cache-Control", "no-store");
      return response;
    },
  };
}

export default createWorker();
