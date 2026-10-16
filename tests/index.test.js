import { describe, expect, it, vi } from "vitest";
import worker, { createWorker } from "../src/index.js";

const env = { VERSION: "v0.0.1", COMMIT: "abc1234" };

describe("worker.fetch", () => {
  it("GetApiVersion_ReturnsVersionCommitAndVersions", async () => {
    // Arrange
    const request = new Request("https://identity.example/api/version");

    // Act
    const response = await worker.fetch(request, env);

    // Assert
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      version: "v0.0.1",
      commit: "abc1234",
      versions: ["v1"],
    });
  });

  it.each([
    ["Success", "/api/version", "GET", env],
    ["NotFound", "/nope", "GET", env],
    ["MethodNotAllowed", "/api/version", "POST", env],
    ["Misconfigured", "/api/version", "GET", {}],
  ])("%s_SetsCacheControlNoStore", async (_scenario, path, method, bindings) => {
    // Arrange
    const request = new Request(`https://identity.example${path}`, { method });
    const logger = { warn: vi.fn() };

    // Act
    const response = await createWorker({ logger }).fetch(request, bindings);

    // Assert
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each([
    ["UnknownPath", "/nope"],
    ["UnknownPathWithoutConfig", "/other"],
  ])("%s_ReturnsJsonNotFound", async (_scenario, path) => {
    // Arrange
    const request = new Request(`https://identity.example${path}`);

    // Act
    const response = await worker.fetch(request, {});

    // Assert
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ error: "Not found." });
  });

  it.each([["POST"], ["PUT"], ["DELETE"], ["HEAD"]])(
    "%sOnApiVersion_Returns405WithAllowHeader",
    async (method) => {
      // Arrange
      const request = new Request("https://identity.example/api/version", { method });

      // Act
      const response = await worker.fetch(request, env);

      // Assert
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
    },
  );

  it("MissingStamp_ReturnsJson503", async () => {
    // Arrange
    const request = new Request("https://identity.example/api/version");

    const logger = { warn: vi.fn() };

    // Act
    const response = await createWorker({ logger }).fetch(request, {});

    // Assert
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Service is not configured." });
    expect(logger.warn).toHaveBeenCalledWith("invalid worker configuration", {
      message: "VERSION must be a non-empty string.",
    });
  });
});

describe("createWorker", () => {
  it.each([
    ["NullLogger", { logger: null }],
    ["LoggerWithoutWarn", { logger: {} }],
  ])("%s_ThrowsTypeError", (_scenario, options) => {
    // Arrange / Act / Assert
    expect(() => createWorker(options)).toThrow(TypeError);
  });
});

describe("worker.fetch local development", () => {
  it("LocalEnvironmentWithoutStamp_ReturnsLocalVersionAndCommit", async () => {
    // Arrange
    const request = new Request("https://identity.example/api/version");

    // Act
    const response = await worker.fetch(request, { ENVIRONMENT: "local" });

    // Assert
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      version: "local",
      commit: "local",
      versions: ["v1"],
    });
  });
});
