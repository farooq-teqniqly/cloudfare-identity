import { describe, expect, it, vi } from "vitest";
import { runVerifyStamp } from "../../src/deploy/run-verify-stamp.js";

const env = {
  BASE_URL: "https://identity.example",
  EXPECTED_VERSION: "v0.0.1",
  EXPECTED_COMMIT: "abc1234",
};

function createOptions(overrides = {}) {
  return {
    env,
    fetch: vi.fn(
      async () => new Response(JSON.stringify({ version: "v0.0.1", commit: "abc1234" })),
    ),
    sleep: vi.fn(async () => {}),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...overrides,
  };
}

describe("runVerifyStamp", () => {
  it("LiveStampMatches_ReturnsZero", async () => {
    // Arrange
    const options = createOptions();

    // Act
    const exitCode = await runVerifyStamp(options);

    // Assert
    expect(exitCode).toBe(0);
    expect(options.logger.info).toHaveBeenCalledWith(expect.stringContaining("v0.0.1"));
  });

  it("LiveStampNeverMatches_LogsExpectedAndReturnsOne", async () => {
    // Arrange
    const options = createOptions({
      fetch: vi.fn(
        async () => new Response(JSON.stringify({ version: "v0.0.0", commit: "0000000" })),
      ),
    });

    // Act
    const exitCode = await runVerifyStamp(options);

    // Assert
    expect(exitCode).toBe(1);
    expect(options.logger.error).toHaveBeenCalledWith(expect.stringContaining("abc1234"));
  });

  it("AccessCredentialsInEnv_SentToLiveEndpoint", async () => {
    // Arrange
    const options = createOptions({
      env: { ...env, CF_ACCESS_CLIENT_ID: "id.access", CF_ACCESS_CLIENT_SECRET: "secret" },
    });

    // Act
    await runVerifyStamp(options);

    // Assert
    expect(options.fetch.mock.calls[0][1].headers["CF-Access-Client-Id"]).toBe("id.access");
  });

  it.each([["BASE_URL"], ["EXPECTED_VERSION"], ["EXPECTED_COMMIT"]])(
    "Missing%s_LogsErrorNamingVariableAndReturnsOne",
    async (variable) => {
      // Arrange
      const options = createOptions({ env: { ...env, [variable]: "" } });

      // Act
      const exitCode = await runVerifyStamp(options);

      // Assert
      expect(exitCode).toBe(1);
      expect(options.logger.error).toHaveBeenCalledWith(expect.stringContaining(variable));
      expect(options.fetch).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["OnlyClientId", { CF_ACCESS_CLIENT_ID: "id.access" }],
    ["OnlyClientSecret", { CF_ACCESS_CLIENT_SECRET: "secret" }],
  ])("%s_LogsErrorAndReturnsOne", async (_scenario, partial) => {
    // Arrange
    const options = createOptions({ env: { ...env, ...partial } });

    // Act
    const exitCode = await runVerifyStamp(options);

    // Assert
    expect(exitCode).toBe(1);
    expect(options.logger.error).toHaveBeenCalledWith(expect.stringContaining("CF_ACCESS"));
    expect(options.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["MissingOptions", undefined],
    ["MissingEnv", { env: undefined }],
    ["MissingFetch", { fetch: undefined }],
    ["MissingSleep", { sleep: undefined }],
    ["LoggerWithoutError", { logger: { info: () => {}, warn: () => {} } }],
  ])("%s_ThrowsTypeError", async (_scenario, overrides) => {
    // Arrange
    const options = overrides === undefined ? undefined : createOptions(overrides);

    // Act / Assert
    await expect(runVerifyStamp(options)).rejects.toThrow(TypeError);
  });
});
