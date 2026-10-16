import { describe, expect, it, vi } from "vitest";
import { StampVerificationError, verifyStamp } from "../../src/deploy/verify-stamp.js";

const expected = { version: "v0.0.1", commit: "abc1234" };
const baseUrl = "https://identity.example";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

function stamped(overrides = {}) {
  return jsonResponse({ ...expected, versions: ["v1"], ...overrides });
}

function createOptions(overrides = {}) {
  return {
    baseUrl,
    expected,
    fetch: vi.fn(async () => stamped()),
    sleep: vi.fn(async () => {}),
    logger: { warn: vi.fn() },
    maxAttempts: 3,
    intervalMs: 10,
    ...overrides,
  };
}

describe("verifyStamp", () => {
  it("LiveStampMatches_ResolvesAfterOneRequest", async () => {
    // Arrange
    const options = createOptions();

    // Act
    await verifyStamp(options);

    // Assert
    expect(options.fetch).toHaveBeenCalledTimes(1);
    expect(options.fetch.mock.calls[0][0]).toBe("https://identity.example/api/version");
    expect(options.sleep).not.toHaveBeenCalled();
  });

  it("BaseUrlWithTrailingSlash_RequestsSinglePathSeparator", async () => {
    // Arrange
    const options = createOptions({ baseUrl: "https://identity.example/" });

    // Act
    await verifyStamp(options);

    // Assert
    expect(options.fetch.mock.calls[0][0]).toBe("https://identity.example/api/version");
  });

  it("StaleStampThenMatch_WaitsAndResolves", async () => {
    // Arrange
    const options = createOptions();
    options.fetch
      .mockResolvedValueOnce(stamped({ version: "v0.0.0", commit: "0000000" }))
      .mockResolvedValueOnce(stamped());

    // Act
    await verifyStamp(options);

    // Assert
    expect(options.fetch).toHaveBeenCalledTimes(2);
    expect(options.sleep).toHaveBeenCalledExactlyOnceWith(10);
  });

  it.each([
    ["VersionDiffers", { version: "v0.0.2" }],
    ["CommitDiffers", { commit: "def5678" }],
  ])("%s_FailsNamingExpectedAndLastReportedStamp", async (_scenario, override) => {
    // Arrange
    const options = createOptions({ fetch: vi.fn(async () => stamped(override)) });
    const reported = { ...expected, ...override };

    // Act
    const failure = await verifyStamp(options).catch((error) => error);

    // Assert
    expect(failure).toBeInstanceOf(StampVerificationError);
    expect(failure.message).toContain("v0.0.1");
    expect(failure.message).toContain("abc1234");
    expect(failure.message).toContain(reported.version);
    expect(failure.message).toContain(reported.commit);
    expect(options.fetch).toHaveBeenCalledTimes(3);
    expect(options.sleep).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["NotAnObject", "text"],
    ["Null", null],
    ["Array", []],
    ["MissingCommit", { version: "v0.0.1" }],
    ["EmptyVersion", { version: "", commit: "abc1234" }],
    ["NonStringCommit", { version: "v0.0.1", commit: 7 }],
  ])("Malformed%sBody_FailsAfterBoundedAttempts", async (_scenario, body) => {
    // Arrange
    const options = createOptions({ fetch: vi.fn(async () => jsonResponse(body)) });

    // Act
    const failure = await verifyStamp(options).catch((error) => error);

    // Assert
    expect(failure).toBeInstanceOf(StampVerificationError);
    expect(failure.message).toContain("malformed");
    expect(options.fetch).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["HttpError", async () => jsonResponse({ error: "down" }, 503)],
    ["NonJsonBody", async () => new Response("<html>", { status: 200 })],
    [
      "NetworkFailure",
      async () => {
        throw new Error("offline");
      },
    ],
  ])("%sThenMatch_LogsWarningAndResolves", async (_scenario, failingFetch) => {
    // Arrange
    const options = createOptions();
    options.fetch.mockImplementationOnce(failingFetch).mockResolvedValueOnce(stamped());

    // Act
    await verifyStamp(options);

    // Assert
    expect(options.logger.warn).toHaveBeenCalledTimes(1);
    expect(options.fetch).toHaveBeenCalledTimes(2);
  });

  it("EveryRequestFails_FailsNamingLastFailure", async () => {
    // Arrange
    const options = createOptions({
      fetch: vi.fn(async () => {
        throw new Error("offline");
      }),
    });

    // Act
    const failure = await verifyStamp(options).catch((error) => error);

    // Assert
    expect(failure).toBeInstanceOf(StampVerificationError);
    expect(failure.message).toContain("offline");
    expect(failure.message).toContain("v0.0.1");
    expect(options.fetch).toHaveBeenCalledTimes(3);
  });

  it("AccessCredentials_SentAsServiceTokenHeaders", async () => {
    // Arrange
    const options = createOptions({
      accessCredentials: { clientId: "id.access", clientSecret: "secret" },
    });

    // Act
    await verifyStamp(options);

    // Assert
    const { headers } = options.fetch.mock.calls[0][1];
    expect(headers["CF-Access-Client-Id"]).toBe("id.access");
    expect(headers["CF-Access-Client-Secret"]).toBe("secret");
  });

  it("NoAccessCredentials_SendsNoServiceTokenHeaders", async () => {
    // Arrange
    const options = createOptions();

    // Act
    await verifyStamp(options);

    // Assert
    const { headers } = options.fetch.mock.calls[0][1];
    expect(headers).not.toHaveProperty("CF-Access-Client-Id");
    expect(headers).not.toHaveProperty("CF-Access-Client-Secret");
  });

  it("CallerSignalAborted_AbortsSignalPassedToFetch", async () => {
    // Arrange
    const controller = new AbortController();
    const options = createOptions({ signal: controller.signal });

    // Act
    await verifyStamp(options);
    controller.abort();

    // Assert
    expect(options.fetch.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it("NoCallerSignal_PassesPerRequestTimeoutSignalToFetch", async () => {
    // Arrange
    const options = createOptions();

    // Act
    await verifyStamp(options);

    // Assert
    const { signal } = options.fetch.mock.calls[0][1];
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
  });

  it("LongMalformedBody_TruncatesLastReportedInFailure", async () => {
    // Arrange
    const options = createOptions({
      fetch: vi.fn(async () => jsonResponse({ junk: "x".repeat(5000) })),
    });

    // Act
    const failure = await verifyStamp(options).catch((error) => error);

    // Assert
    expect(failure.message.length).toBeLessThan(600);
  });

  it.each([
    ["MissingOptions", undefined],
    ["MissingBaseUrl", { baseUrl: "" }],
    ["MissingExpected", { expected: undefined }],
    ["EmptyExpectedVersion", { expected: { version: "", commit: "abc1234" } }],
    ["EmptyExpectedCommit", { expected: { version: "v0.0.1", commit: "" } }],
    ["MissingFetch", { fetch: undefined }],
    ["MissingSleep", { sleep: undefined }],
    ["LoggerWithoutWarn", { logger: {} }],
  ])("%s_ThrowsTypeError", async (_scenario, overrides) => {
    // Arrange
    const options = overrides === undefined ? undefined : createOptions(overrides);

    // Act / Assert
    await expect(verifyStamp(options)).rejects.toThrow(TypeError);
  });

  it.each([
    ["ZeroAttempts", { maxAttempts: 0 }],
    ["FractionalAttempts", { maxAttempts: 1.5 }],
    ["NegativeInterval", { intervalMs: -1 }],
    ["ZeroRequestTimeout", { requestTimeoutMs: 0 }],
  ])("%s_ThrowsRangeError", async (_scenario, overrides) => {
    // Arrange
    const options = createOptions(overrides);

    // Act / Assert
    await expect(verifyStamp(options)).rejects.toThrow(RangeError);
  });
});
