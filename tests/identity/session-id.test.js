import { describe, expect, it, vi } from "vitest";
import { deriveSessionId } from "../../src/identity/session-id.js";

describe("deriveSessionId", () => {
  it("Nonce_ReturnsThirtyTwoLowercaseHexCharactersThatAreNotTheNonce", async () => {
    // Arrange
    const nonce = "raw-nonce-value";
    const logger = { warn: vi.fn() };

    // Act
    const sessionId = await deriveSessionId(nonce, { logger });

    // Assert
    expect(sessionId).toMatch(/^[0-9a-f]{32}$/);
    expect(sessionId).not.toBe(nonce);
  });

  it("SameNonce_ReturnsSameSessionId", async () => {
    // Arrange
    const logger = { warn: vi.fn() };

    // Act
    const first = await deriveSessionId("nonce-a", { logger });
    const second = await deriveSessionId("nonce-a", { logger });

    // Assert
    expect(first).toBe(second);
  });

  it("DifferentNonces_ReturnDifferentSessionIds", async () => {
    // Arrange
    const logger = { warn: vi.fn() };

    // Act
    const first = await deriveSessionId("nonce-a", { logger });
    const second = await deriveSessionId("nonce-b", { logger });

    // Assert
    expect(first).not.toBe(second);
  });

  it.each([
    ["Undefined", undefined],
    ["Null", null],
    ["EmptyString", ""],
    ["Number", 42],
    ["Object", {}],
  ])("%sNonce_ReturnsUndefinedWithoutWarning", async (_scenario, nonce) => {
    // Arrange
    const logger = { warn: vi.fn() };

    // Act
    const sessionId = await deriveSessionId(nonce, { logger });

    // Assert
    expect(sessionId).toBeUndefined();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("DigestFails_ReturnsUndefinedAndLogsWarning", async () => {
    // Arrange
    const logger = { warn: vi.fn() };
    const digest = vi.fn().mockRejectedValue(new Error("digest unavailable"));

    // Act
    const sessionId = await deriveSessionId("nonce-a", { logger, digest });

    // Assert
    expect(sessionId).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith("session id could not be derived", {
      message: "digest unavailable",
    });
  });

  it.each([
    ["Empty", 0],
    ["Short", 8],
  ])("Digest%sResult_ReturnsUndefinedAndLogsWarning", async (_scenario, length) => {
    // Arrange
    const logger = { warn: vi.fn() };
    const digest = vi.fn().mockResolvedValue(new Uint8Array(length).buffer);

    // Act
    const sessionId = await deriveSessionId("nonce-a", { logger, digest });

    // Assert
    expect(sessionId).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith("session id could not be derived", {
      message: "digest returned fewer than 16 bytes",
    });
  });

  it.each([
    ["Null", null, "null"],
    ["Undefined", undefined, "undefined"],
    ["String", "boom", "boom"],
  ])("DigestRejectsWith%s_ReturnsUndefinedAndLogsWarning", async (_scenario, reason, message) => {
    // Arrange
    const logger = { warn: vi.fn() };
    const digest = vi.fn().mockRejectedValue(reason);

    // Act
    const sessionId = await deriveSessionId("nonce-a", { logger, digest });

    // Assert
    expect(sessionId).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith("session id could not be derived", { message });
  });

  it.each([
    ["MissingOptions", undefined, /logger must/],
    ["LoggerWithoutWarn", { logger: {} }, /logger must/],
    ["DigestNotAFunction", { logger: { warn: vi.fn() }, digest: "no" }, /digest must/],
  ])("%s_ThrowsTypeErrorNamingTheParameter", async (_scenario, options, message) => {
    // Arrange
    const nonce = "nonce-a";

    // Act / Assert
    await expect(deriveSessionId(nonce, options)).rejects.toThrow(message);
  });
});
