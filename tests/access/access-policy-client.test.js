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

  it.each([
    "FAKEPART1\nFAKEPART2",
    "FAKEPART1 FAKEPART2",
    "FAKEPART1\0FAKEPART2",
    "FAKEPART\u00e9",
  ])("ApiTokenWithInvalidCharacter_%j_ThrowsWithoutTheValue", (apiToken) => {
    // Act / Assert
    expect(() => createAccessPolicyClient({ ...options(vi.fn()), apiToken })).toThrow(
      new TypeError("apiToken must contain only printable ASCII characters."),
    );
  });

  it("NonJsonResponse_ThrowsWithStatus", async () => {
    // Arrange
    const fetch = vi.fn(async () => ({
      ok: false,
      status: 502,
      json: async () => JSON.parse("<html>"),
    }));

    // Act / Assert
    await expect(createAccessPolicyClient(options(fetch)).getPolicy("pol")).rejects.toThrow(
      "Cloudflare API request failed: HTTP 502: response was not JSON",
    );
  });

  it.each([
    ["getPolicy", (client, signal) => client.getPolicy("pol", { signal })],
    ["updatePolicy", (client, signal) => client.updatePolicy("pol", {}, { signal })],
  ])("Signal_%s_IsPassedToFetch", async (_name, run) => {
    // Arrange
    const fetch = vi.fn(async () => reply(200, { success: true, result: {} }));
    const { signal } = new AbortController();

    // Act
    await run(createAccessPolicyClient(options(fetch)), signal);

    // Assert
    expect(fetch).toHaveBeenCalledWith(URL, expect.objectContaining({ signal }));
  });
});
