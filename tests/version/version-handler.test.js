import { describe, expect, it } from "vitest";
import { handleVersion } from "../../src/version/version-handler.js";

describe("handleVersion", () => {
  it("BuildStamp_ReturnsBuildAndVersions", async () => {
    // Arrange
    const build = "abc123";

    // Act
    const response = handleVersion({ build });

    // Assert
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ build: "abc123", versions: ["v1"] });
  });

  it.each([
    ["MissingOptions", undefined],
    ["EmptyBuild", { build: "" }],
    ["NonStringBuild", { build: 7 }],
  ])("%s_ThrowsTypeError", (_scenario, options) => {
    // Arrange / Act / Assert
    expect(() => handleVersion(options)).toThrow(TypeError);
  });
});
