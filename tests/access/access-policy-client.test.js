import { describe, expect, it, vi } from "vitest";
import { createAccessPolicyClient } from "../../src/access/access-policy-client.js";

const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
const options = (fetch) => ({ accountId: "acct", apiToken: "token", fetch });
const URL = "https://api.cloudflare.com/client/v4/accounts/acct/access/policies/pol";

describe("createAccessPolicyClient", () => {
  it.each([
    ["accountId", { accountId: "" }],
    ["apiToken", { apiToken: undefined }],
    ["fetch", { fetch: "nope" }],
  ])("Invalid_%s_ThrowsTypeError", (name, override) => {
    // Act / Assert
    expect(() => createAccessPolicyClient({ ...options(vi.fn()), ...override })).toThrow(name);
  });

  it("GetPolicy_RequestsThePolicyWithTheToken", async () => {
    // Arrange
    const fetch = vi.fn(async () => reply(200, { success: true, result: { name: "users" } }));

    // Act
    const policy = await createAccessPolicyClient(options(fetch)).getPolicy("pol");

    // Assert
    expect(policy).toEqual({ name: "users" });
    expect(fetch).toHaveBeenCalledWith(URL, {
      method: "GET",
      headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
    });
  });

  it("UpdatePolicy_PutsTheBody", async () => {
    // Arrange
    const fetch = vi.fn(async () => reply(200, { success: true, result: {} }));

    // Act
    await createAccessPolicyClient(options(fetch)).updatePolicy("pol", { name: "users" });

    // Assert
    expect(fetch).toHaveBeenCalledWith(
      URL,
      expect.objectContaining({ method: "PUT", body: '{"name":"users"}' }),
    );
  });

  it("RefusedRequest_ThrowsWithStatusAndDetail", async () => {
    // Arrange
    const fetch = vi.fn(async () =>
      reply(403, { success: false, errors: [{ message: "forbidden" }] }),
    );

    // Act / Assert
    await expect(createAccessPolicyClient(options(fetch)).getPolicy("pol")).rejects.toThrow(
      "Cloudflare API request failed: HTTP 403: forbidden",
    );
  });
});
