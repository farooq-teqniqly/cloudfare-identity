import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { createWorker } from "../src/index.js";
import { provisionUser } from "../src/provisioning/provision-user.js";
import { registerApplication } from "../src/provisioning/register-application.js";
import { createAccessSigner } from "./helpers/access-token.js";
import { openIdentityDatabase } from "./helpers/identity-database.js";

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
    ["FetchNotAFunction", { fetch: "no" }],
    ["CacheWithoutMatchAndPut", { cache: {} }],
    ["NowNotAFunction", { now: "no" }],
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

describe("worker.fetch /v1/identity", () => {
  const NOW_MS = 1_800_000_000_000;
  let database;
  let signer;

  beforeAll(async () => {
    database = await openIdentityDatabase();
    signer = await createAccessSigner("key-1");
  });

  beforeEach(async () => {
    await database.reset();
    await registerApplication({
      db: database.db,
      name: "Trainfree.Admin",
      audience: "admin-aud",
      roles: ["Administrator", "User"],
    });
    await provisionUser({
      db: database.db,
      email: "ada@example.com",
      applicationName: "Trainfree.Admin",
      roleName: "Administrator",
    });
  });

  afterAll(async () => {
    await database.dispose();
  });

  function createFixture() {
    const stored = new Map();
    const keyFetch = vi.fn(async () =>
      Response.json({ keys: [signer.jwk] }, { headers: { "Cache-Control": "max-age=300" } }),
    );
    const cache = {
      match: async (key) => stored.get(key.url)?.clone(),
      put: async (key, response) => {
        stored.set(key.url, response);
      },
    };
    const logger = { warn: vi.fn() };
    const identityWorker = createWorker({ logger, fetch: keyFetch, cache, now: () => NOW_MS });
    const env = {
      ...{ VERSION: "v0.0.1", COMMIT: "abc1234" },
      DB: database.db,
      ACCESS_TEAM_DOMAIN: "team",
      ADMIN_INTERNAL_KEY: "admin-secret",
    };
    return { identityWorker, env, keyFetch, logger };
  }

  async function identityRequest({ method = "GET" } = {}) {
    const token = await signer.sign({
      iss: "https://team.cloudflareaccess.com",
      aud: ["admin-aud"],
      exp: NOW_MS / 1000 + 600,
      email: "ada@example.com",
    });
    return new Request("https://identity.example/v1/identity", {
      method,
      headers: {
        "X-Identity-Application": "Trainfree.Admin",
        "X-Identity-Credential": "admin-secret",
        Cookie: `CF_Authorization=${token}`,
      },
    });
  }

  it("ValidRequest_Returns200WithNoStoreAndFetchesKeysFromTeamDomain", async () => {
    // Arrange
    const { identityWorker, env, keyFetch } = createFixture();

    // Act
    const response = await identityWorker.fetch(await identityRequest(), env);

    // Assert
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      email: "ada@example.com",
      role: "Administrator",
    });
    expect(keyFetch).toHaveBeenCalledWith(
      "https://team.cloudflareaccess.com/cdn-cgi/access/certs",
      expect.anything(),
    );
  });

  it("MixedCaseTeamDomain_Returns200AndFetchesKeysFromLowercaseHost", async () => {
    // Arrange
    const { identityWorker, env, keyFetch } = createFixture();

    // Act
    const response = await identityWorker.fetch(await identityRequest(), {
      ...env,
      ACCESS_TEAM_DOMAIN: "Team",
    });

    // Assert
    expect(response.status).toBe(200);
    expect(keyFetch).toHaveBeenCalledWith(
      "https://team.cloudflareaccess.com/cdn-cgi/access/certs",
      expect.anything(),
    );
  });

  it("SecondRequest_ReusesCachedKeys", async () => {
    // Arrange
    const { identityWorker, env, keyFetch } = createFixture();
    await identityWorker.fetch(await identityRequest(), env);

    // Act
    const response = await identityWorker.fetch(await identityRequest(), env);

    // Assert
    expect(response.status).toBe(200);
    expect(keyFetch).toHaveBeenCalledTimes(1);
  });

  it.each([["POST"], ["PUT"], ["DELETE"]])("%s_Returns405WithAllowHeader", async (method) => {
    // Arrange
    const { identityWorker, env } = createFixture();

    // Act
    const response = await identityWorker.fetch(await identityRequest({ method }), env);

    // Assert
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
  });

  it.each([
    ["Missing", undefined],
    ["Blank", " "],
    ["NotADnsLabel", "team/evil"],
  ])("%sTeamDomain_Returns503JsonAndLogsWarning", async (_scenario, teamDomain) => {
    // Arrange
    const { identityWorker, env, logger } = createFixture();

    // Act
    const response = await identityWorker.fetch(await identityRequest(), {
      ...env,
      ACCESS_TEAM_DOMAIN: teamDomain,
    });

    // Assert
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Service is not configured." });
    expect(logger.warn).toHaveBeenCalledWith("invalid worker configuration", {
      message: "ACCESS_TEAM_DOMAIN must be a valid team name.",
    });
  });

  it("UnhandledFailure_Returns503JsonAndLogsWarning", async () => {
    // Arrange
    const { identityWorker, env, logger } = createFixture();
    const failingEnv = { ...env, ADMIN_INTERNAL_KEY: undefined, DB: {} };

    // Act
    const response = await identityWorker.fetch(await identityRequest(), failingEnv);

    // Assert
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(logger.warn).toHaveBeenCalledWith("identity request failed", {
      message: "env.DB must be a D1 database with a prepare function.",
      stack: expect.stringContaining("TypeError"),
    });
  });
});
