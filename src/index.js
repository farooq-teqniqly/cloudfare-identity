import { loadConfig } from "./config/config.js";
import { jsonError } from "./http/json-error.js";
import { handleVersion } from "./version/version-handler.js";

export default {
  /**
   * Worker entry point that routes requests to their handlers.
   *
   * @param {Request} request - The incoming request.
   * @param {Record<string, unknown>} env - The Worker environment bindings.
   * @returns {Promise<Response>} The response; misconfiguration yields a JSON `503`.
   */
  async fetch(request, env) {
    let config;
    try {
      config = loadConfig(env);
    } catch (error) {
      console.warn("invalid worker configuration", { message: error.message });
      return jsonError(503, "Service is not configured.");
    }

    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/api/version") {
      return handleVersion(config);
    }

    return jsonError(404, "Not found.");
  },
};
