import { describe, expect, it } from "vitest";
import { jsonError } from "../../src/http/json-error.js";

describe("jsonError", () => {
  it("ValidStatusAndMessage_ReturnsJsonResponseWithErrorBody", async () => {
    // Arrange
    const status = 404;
    const message = "Not found.";

    // Act
    const response = jsonError(status, message);

    // Assert
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ error: "Not found." });
  });

  it.each([
    ["NonIntegerStatus", "404", "Not found."],
    ["StatusBelow400", 200, "Not found."],
    ["StatusAbove599", 600, "Not found."],
  ])("%s_ThrowsRangeOrTypeError", (_scenario, status, message) => {
    // Arrange / Act / Assert
    expect(() => jsonError(status, message)).toThrow(/status/);
  });

  it.each([
    ["MissingMessage", undefined],
    ["EmptyMessage", ""],
    ["NonStringMessage", 42],
  ])("%s_ThrowsTypeError", (_scenario, message) => {
    // Arrange / Act / Assert
    expect(() => jsonError(500, message)).toThrow(TypeError);
  });
});
