import { describe, expect, it, vi } from "vitest";
import { runProvision } from "../../src/provision/run-provision.js";

const env = { CLOUDFLARE_API_TOKEN: "token", CLOUDFLARE_ACCOUNT_ID: "acct" };

function createLogger() {
  return { info: vi.fn(), error: vi.fn() };
}

function jsonResponse(body) {
  return new Response(JSON.stringify(body), { status: 200 });
}

describe("runProvision", () => {
  it("NoExistingDatabase_CreatesPrintsIdAndReturnsZero", async () => {
    // Arrange
    const logger = createLogger();
    const fetch = vi.fn(async (_url, init) =>
      init.method === "POST"
        ? jsonResponse({ success: true, result: { uuid: "new-id", name: "cloudfare-identity" } })
        : jsonResponse({ success: true, result: [] }),
    );

    // Act
    const exitCode = await runProvision({ env, fetch, logger });

    // Assert
    expect(exitCode).toBe(0);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("new-id"));
    expect(fetch.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
  });

  it("ExistingDatabase_PrintsExistingIdWithoutCreatingAndReturnsZero", async () => {
    // Arrange
    const logger = createLogger();
    const fetch = vi.fn(async () =>
      jsonResponse({ success: true, result: [{ uuid: "old-id", name: "cloudfare-identity" }] }),
    );

    // Act
    const exitCode = await runProvision({ env, fetch, logger });

    // Assert
    expect(exitCode).toBe(0);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("old-id"));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("CloudflareUnreachable_LogsErrorAndReturnsOne", async () => {
    // Arrange
    const logger = createLogger();
    const fetch = vi.fn(async () => {
      throw new Error("offline");
    });

    // Act
    const exitCode = await runProvision({ env, fetch, logger });

    // Assert
    expect(exitCode).toBe(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("Cloudflare API request failed"),
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["MissingToken", { CLOUDFLARE_ACCOUNT_ID: "acct" }, "CLOUDFLARE_API_TOKEN"],
    ["MissingAccountId", { CLOUDFLARE_API_TOKEN: "token" }, "CLOUDFLARE_ACCOUNT_ID"],
  ])("%s_LogsErrorNamingVariableAndReturnsOne", async (_scenario, badEnv, variable) => {
    // Arrange
    const logger = createLogger();
    const fetch = vi.fn();

    // Act
    const exitCode = await runProvision({ env: badEnv, fetch, logger });

    // Assert
    expect(exitCode).toBe(1);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining(variable));
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["MissingOptions", undefined],
    ["MissingEnv", { fetch: () => {}, logger: createLogger() }],
    ["MissingFetch", { env, logger: createLogger() }],
    ["LoggerWithoutError", { env, fetch: () => {}, logger: { info: () => {} } }],
  ])("%s_ThrowsTypeError", async (_scenario, options) => {
    // Arrange / Act / Assert
    await expect(runProvision(options)).rejects.toThrow(TypeError);
  });
});
