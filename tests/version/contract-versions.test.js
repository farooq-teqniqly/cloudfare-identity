import { describe, expect, it } from "vitest";
import { CONTRACT_VERSIONS } from "../../src/version/contract-versions.js";

describe("CONTRACT_VERSIONS", () => {
  it("PublishedContract_ServesOnlyV1", () => {
    // Arrange / Act / Assert
    expect(CONTRACT_VERSIONS).toEqual(["v1"]);
  });

  it("Constant_IsFrozen", () => {
    // Arrange / Act / Assert
    expect(Object.isFrozen(CONTRACT_VERSIONS)).toBe(true);
  });
});
