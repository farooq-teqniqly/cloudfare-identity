const API_BASE = "https://api.cloudflare.com/client/v4";

/**
 * Creates a minimal Cloudflare REST client for reusable Access policies.
 *
 * @param {{ accountId: string, apiToken: string, fetch: typeof fetch }} options - The account,
 *   an API token allowed to edit Access policies, and the `fetch` implementation.
 * @returns {{ getPolicy: (policyId: string, options?: { signal?: AbortSignal }) => Promise<object>,
 *   updatePolicy: (policyId: string, body: object, options?: { signal?: AbortSignal }) =>
 *   Promise<void> }} The client. Both methods throw an `Error` starting "Cloudflare API request
 *   failed".
 * @throws {TypeError} If `accountId` or `apiToken` is not a non-empty string, `apiToken`
 *   contains anything but printable ASCII (which excludes whitespace), or `fetch` is not a function.
 */
export function createAccessPolicyClient(options) {
  const { accountId, apiToken, fetch } = options ?? {};
  if (typeof accountId !== "string" || accountId === "") {
    throw new TypeError("accountId must be a non-empty string.");
  }
  if (typeof apiToken !== "string" || apiToken === "") {
    throw new TypeError("apiToken must be a non-empty string.");
  }
  // `fetch` quotes an invalid header value in its error, which would log the token.
  if (!/^[!-~]+$/.test(apiToken)) {
    throw new TypeError("apiToken must contain only printable ASCII characters.");
  }
  if (typeof fetch !== "function") {
    throw new TypeError("fetch must be a function.");
  }

  async function call(policyId, init) {
    try {
      const response = await fetch(
        `${API_BASE}/accounts/${accountId}/access/policies/${policyId}`,
        {
          ...init,
          headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
        },
      );
      let body;
      try {
        body = await response.json();
      } catch (error) {
        throw new Error(`HTTP ${response.status}: response was not JSON`, { cause: error });
      }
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
    getPolicy: (policyId, { signal } = {}) => call(policyId, { method: "GET", signal }),
    async updatePolicy(policyId, body, { signal } = {}) {
      await call(policyId, { method: "PUT", body: JSON.stringify(body), signal });
    },
  };
}
