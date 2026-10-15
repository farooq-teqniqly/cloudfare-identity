import { describe, expect, it } from "vitest";
import worker from "../src/index.js";

const env = { BUILD_STAMP: "abc123" };

describe("worker.fetch", () => {
  it("GetApiVersion_ReturnsBuildAndVersions", async () => {
    // Arrange
    const request = new Request("https://identity.example/api/version");

    // Act
    const response = await worker.fetch(request, env);

    // Assert
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ build: "abc123", versions: ["v1"] });
  });

  it.each([
    ["UnknownPath", "GET", "/nope"],
    ["WrongMethod", "POST", "/api/version"],
  ])("%s_ReturnsJsonNotFound", async (_scenario, method, path) => {
    // Arrange
    const request = new Request(`https://identity.example${path}`, { method });

    // Act
    const response = await worker.fetch(request, env);

    // Assert
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ error: expect.any(String) });
  });

  it("MissingBuildStamp_ReturnsJson503", async () => {
    // Arrange
    const request = new Request("https://identity.example/api/version");

    // Act
    const response = await worker.fetch(request, {});

    // Assert
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: expect.any(String) });
  });
});
