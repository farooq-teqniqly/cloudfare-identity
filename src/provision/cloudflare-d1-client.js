const API_BASE = "https://api.cloudflare.com/client/v4";
const PAGE_SIZE = 100;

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

  async function call(init, query = "") {
    let response;
    try {
      response = await fetch(`${url}${query}`, {
        ...init,
        headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
      });
      const body = await response.json();
      if (!response.ok || body.success !== true) {
        const detail = body.errors?.map((error) => error.message).join("; ") ?? "no detail";
        throw new Error(`HTTP ${response.status}: ${detail}`);
      }
      return body;
    } catch (error) {
      throw new Error(`Cloudflare API request failed: ${error.message}`, { cause: error });
    }
  }

  return {
    /**
     * Lists every database in the account, following pagination.
     *
     * @returns {Promise<{ id: string, name: string }[]>} The databases.
     * @throws {Error} If a request fails; the message starts "Cloudflare API request failed".
     */
    async listDatabases() {
      const databases = [];
      let totalPages = 1;
      for (let page = 1; page <= totalPages; page += 1) {
        const body = await call({ method: "GET" }, `?per_page=${PAGE_SIZE}&page=${page}`);
        databases.push(...body.result.map(({ uuid, name }) => ({ id: uuid, name })));
        totalPages = body.result_info?.total_pages ?? 1;
      }
      return databases;
    },
    /**
     * Creates a database.
     *
     * @param {string} name - The database name.
     * @returns {Promise<{ id: string, name: string }>} The created database.
     * @throws {Error} If the request fails; the message starts "Cloudflare API request failed".
     */
    async createDatabase(name) {
      const { result } = await call({ method: "POST", body: JSON.stringify({ name }) });
      return { id: result.uuid, name };
    },
  };
}
