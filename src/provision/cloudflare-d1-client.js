const API_BASE = "https://api.cloudflare.com/client/v4";

/**
 * Creates a minimal Cloudflare REST client for D1 database management.
 *
 * @param {{ accountId: string, apiToken: string, fetch: typeof fetch }} options - The account,
 *   an API token allowed to manage D1, and the `fetch` implementation.
 * @returns {import("./provision-database.js").D1Client} The client.
 * @throws {TypeError} If `accountId` or `apiToken` is not a non-empty string, or `fetch` is not
 *   a function.
 */
export function createD1Client(options) {
  const { accountId, apiToken, fetch } = options ?? {};
  if (typeof accountId !== "string" || accountId === "") {
    throw new TypeError("accountId must be a non-empty string.");
  }
  if (typeof apiToken !== "string" || apiToken === "") {
    throw new TypeError("apiToken must be a non-empty string.");
  }
  if (typeof fetch !== "function") {
    throw new TypeError("fetch must be a function.");
  }

  const url = `${API_BASE}/accounts/${accountId}/d1/database`;

  async function call(init) {
    let response;
    try {
      response = await fetch(url, {
        ...init,
        headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
      });
      const body = await response.json();
      if (!response.ok || body.success !== true) {
        const detail = body.errors?.map((error) => error.message).join("; ") ?? "no detail";
        throw new Error(`HTTP ${response.status}: ${detail}`);
      }
      return body.result;
    } catch (error) {
      throw new Error(`Cloudflare API request failed: ${error.message}`, { cause: error });
    }
  }

  return {
    async listDatabases() {
      const result = await call({ method: "GET" });
      return result.map(({ uuid, name }) => ({ id: uuid, name }));
    },
    async createDatabase(name) {
      const { uuid } = await call({ method: "POST", body: JSON.stringify({ name }) });
      return { id: uuid, name };
    },
  };
}
