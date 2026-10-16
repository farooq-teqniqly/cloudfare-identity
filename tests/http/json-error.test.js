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
    ["StringStatus", "404"],
    ["NaNStatus", Number.NaN],
    ["FractionalStatus", 404.5],
  ])("%s_ThrowsTypeError", (_scenario, status) => {
    // Arrange / Act / Assert
    expect(() => jsonError(status, "Not found.")).toThrow(TypeError);
  });

  it.each([
    ["StatusBelow400", 200],
    ["StatusAbove599", 600],
  ])("%s_ThrowsRangeError", (_scenario, status) => {
    // Arrange / Act / Assert
    expect(() => jsonError(status, "Not found.")).toThrow(RangeError);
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
