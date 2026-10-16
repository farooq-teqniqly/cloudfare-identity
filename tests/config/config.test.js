import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/config.js";

describe("loadConfig", () => {
  it("EnvWithStamp_ReturnsVersionAndCommit", () => {
    // Arrange
    const env = { VERSION: "v0.0.1", COMMIT: "abc1234" };

    // Act
    const config = loadConfig(env);

    // Assert
    expect(config).toEqual({ version: "v0.0.1", commit: "abc1234" });
  });

  it.each([
    ["NoStamp", { ENVIRONMENT: "local" }],
    ["EmptyStamp", { ENVIRONMENT: "local", VERSION: "", COMMIT: "" }],
  ])("LocalEnvironmentWith%s_ReportsLocal", (_scenario, env) => {
    // Arrange / Act
    const config = loadConfig(env);

    // Assert
    expect(config).toEqual({ version: "local", commit: "local" });
  });

  it("LocalEnvironmentWithStamp_PrefersSuppliedStamp", () => {
    // Arrange
    const env = { ENVIRONMENT: "local", VERSION: "v0.0.1", COMMIT: "abc1234" };

    // Act
    const config = loadConfig(env);

    // Assert
    expect(config).toEqual({ version: "v0.0.1", commit: "abc1234" });
  });

  it.each([
    ["MissingEnv", undefined, "env must be an object."],
    ["NullEnv", null, "env must be an object."],
    ["MissingVersion", { COMMIT: "abc1234" }, "VERSION must be a non-empty string."],
    ["EmptyVersion", { VERSION: "", COMMIT: "abc1234" }, "VERSION must be a non-empty string."],
    ["NonStringVersion", { VERSION: 7, COMMIT: "abc1234" }, "VERSION must be a non-empty string."],
    ["MissingCommit", { VERSION: "v0.0.1" }, "COMMIT must be a non-empty string."],
    ["EmptyCommit", { VERSION: "v0.0.1", COMMIT: "" }, "COMMIT must be a non-empty string."],
    ["NonStringCommit", { VERSION: "v0.0.1", COMMIT: 7 }, "COMMIT must be a non-empty string."],
    [
      "NoStampInOtherEnvironment",
      { ENVIRONMENT: "production" },
      "VERSION must be a non-empty string.",
    ],
  ])("%s_ThrowsTypeError", (_scenario, env, message) => {
    // Arrange / Act / Assert
    expect(() => loadConfig(env)).toThrow(new TypeError(message));
  });
});
