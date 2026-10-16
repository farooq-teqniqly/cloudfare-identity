import { describe, expect, it, vi } from "vitest";
import { createD1Client } from "../../src/provision/cloudflare-d1-client.js";

const credentials = { accountId: "acct", apiToken: "token" };

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe("createD1Client.listDatabases", () => {
  it("SuccessResponse_ReturnsIdAndName", async () => {
    // Arrange
    const fetch = vi.fn(async () =>
      jsonResponse({ success: true, result: [{ uuid: "u1", name: "a" }] }),
    );
    const client = createD1Client({ ...credentials, fetch });

    // Act
    const databases = await client.listDatabases();

    // Assert
    expect(databases).toEqual([{ id: "u1", name: "a" }]);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acct/d1/database?per_page=100&page=1",
    );
    expect(init.headers.Authorization).toBe("Bearer token");
  });

  it("MultiplePages_ReturnsDatabasesFromEveryPage", async () => {
    // Arrange
    const fetch = vi.fn(async (url) => {
      const isSecondPage = url.endsWith("page=2");
      return jsonResponse({
        success: true,
        result: [{ uuid: isSecondPage ? "u2" : "u1", name: isSecondPage ? "b" : "a" }],
        result_info: { page: isSecondPage ? 2 : 1, total_pages: 2 },
      });
    });
    const client = createD1Client({ ...credentials, fetch });

    // Act
    const databases = await client.listDatabases();

    // Assert
    expect(databases).toEqual([
      { id: "u1", name: "a" },
      { id: "u2", name: "b" },
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["HttpError", jsonResponse({ success: false, errors: [{ message: "bad token" }] }, 403)],
    ["SuccessFalse", jsonResponse({ success: false, errors: [{ message: "nope" }] }, 200)],
  ])("%s_ThrowsErrorNamingFailure", async (_scenario, response) => {
    // Arrange
    const client = createD1Client({ ...credentials, fetch: async () => response });

    // Act / Assert
    await expect(client.listDatabases()).rejects.toThrow(/Cloudflare API request failed/);
  });

  it("NetworkFailure_ThrowsErrorWithCause", async () => {
    // Arrange
    const cause = new Error("offline");
    const client = createD1Client({
      ...credentials,
      fetch: async () => {
        throw cause;
      },
    });

    // Act / Assert
    await expect(client.listDatabases()).rejects.toMatchObject({
      message: expect.stringContaining("Cloudflare API request failed"),
      cause,
    });
  });

  it("NonJsonBody_ThrowsError", async () => {
    // Arrange
    const client = createD1Client({
      ...credentials,
      fetch: async () => new Response("<html>", { status: 502 }),
    });

    // Act / Assert
    await expect(client.listDatabases()).rejects.toThrow(/Cloudflare API request failed/);
  });
});

describe("createD1Client.createDatabase", () => {
  it("SuccessResponse_PostsNameAndReturnsIdAndName", async () => {
    // Arrange
    const fetch = vi.fn(async () =>
      jsonResponse({ success: true, result: { uuid: "u2", name: "cloudfare-identity" } }),
    );
    const client = createD1Client({ ...credentials, fetch });

    // Act
    const database = await client.createDatabase("cloudfare-identity");

    // Assert
    expect(database).toEqual({ id: "u2", name: "cloudfare-identity" });
    const [, init] = fetch.mock.calls[0];
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ name: "cloudfare-identity" });
  });
});

describe("createD1Client", () => {
  it.each([
    ["MissingOptions", undefined],
    ["MissingAccountId", { apiToken: "t", fetch: () => {} }],
    ["EmptyApiToken", { accountId: "a", apiToken: "", fetch: () => {} }],
    ["MissingFetch", { accountId: "a", apiToken: "t" }],
  ])("%s_ThrowsTypeError", (_scenario, options) => {
    // Arrange / Act / Assert
    expect(() => createD1Client(options)).toThrow(TypeError);
  });
});
