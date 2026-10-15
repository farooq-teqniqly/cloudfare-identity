import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/config.js";

describe("loadConfig", () => {
  it("EnvWithBuildStamp_ReturnsBuild", () => {
    // Arrange
    const env = { BUILD_STAMP: "abc123" };

    // Act
    const config = loadConfig(env);

    // Assert
    expect(config).toEqual({ build: "abc123" });
  });

  it.each([
    ["MissingEnv", undefined],
    ["MissingBuildStamp", {}],
    ["EmptyBuildStamp", { BUILD_STAMP: "" }],
  ])("%s_ThrowsTypeError", (_scenario, env) => {
    // Arrange / Act / Assert
    expect(() => loadConfig(env)).toThrow(TypeError);
  });
});
