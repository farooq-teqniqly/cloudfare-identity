import { describe, expect, it } from "vitest";
import { handleVersion } from "../../src/version/version-handler.js";

describe("handleVersion", () => {
  it("Stamp_ReturnsVersionCommitAndVersions", async () => {
    // Arrange
    const stamp = { version: "v0.0.1", commit: "abc1234" };

    // Act
    const response = handleVersion(stamp);

    // Assert
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({
      version: "v0.0.1",
      commit: "abc1234",
      versions: ["v1"],
    });
  });

  it.each([
    ["MissingOptions", undefined],
    ["EmptyVersion", { version: "", commit: "abc1234" }],
    ["NonStringVersion", { version: 7, commit: "abc1234" }],
    ["MissingCommit", { version: "v0.0.1" }],
    ["EmptyCommit", { version: "v0.0.1", commit: "" }],
    ["NonStringCommit", { version: "v0.0.1", commit: 7 }],
  ])("%s_ThrowsTypeError", (_scenario, options) => {
    // Arrange / Act / Assert
    expect(() => handleVersion(options)).toThrow(TypeError);
  });
});
