import { describe, expect, it, vi } from "vitest";
import { createKeyCache, KeyFetchError } from "../../src/identity/key-cache.js";

const TEAM_DOMAIN = "https://team.cloudflareaccess.com";
const CERTS_URL = `${TEAM_DOMAIN}/cdn-cgi/access/certs`;
const KEYS = [{ kid: "key-1", kty: "RSA" }];

function certsResponse(cacheControl) {
  const headers = cacheControl === undefined ? {} : { "Cache-Control": cacheControl };
  return Response.json({ keys: KEYS }, { headers });
}

function createFixture({ fetchImpl } = {}) {
  const state = { now: 1_000_000 };
  const fetch = vi.fn(fetchImpl ?? (async () => certsResponse("public, max-age=300")));
  const logger = { warn: vi.fn() };
  const cache = createKeyCache({ fetch, now: () => state.now, teamDomain: TEAM_DOMAIN, logger });
  return { cache, fetch, logger, state };
}

describe("createKeyCache", () => {
  it.each([
    ["MissingFetch", { fetch: undefined }, /fetch must/],
    ["MissingNow", { now: undefined }, /now must/],
    ["BlankTeamDomain", { teamDomain: " " }, /teamDomain must/],
    ["NonStringTeamDomain", { teamDomain: 3 }, /teamDomain must/],
    ["LoggerWithoutWarn", { logger: {} }, /logger must/],
  ])("%s_ThrowsTypeErrorNamingTheParameter", (_scenario, override, message) => {
    // Arrange
    const options = {
      fetch: vi.fn(),
      now: () => 0,
      teamDomain: TEAM_DOMAIN,
      logger: { warn: vi.fn() },
      ...override,
    };

    // Act / Assert
    expect(() => createKeyCache(options)).toThrow(TypeError);
    expect(() => createKeyCache(options)).toThrow(message);
  });
});

describe("KeyCache.getKeys", () => {
  it("FirstCall_FetchesCertsUrlAndReturnsKeys", async () => {
    // Arrange
    const { cache, fetch } = createFixture();

    // Act
    const keys = await cache.getKeys();

    // Assert
    expect(keys).toEqual(KEYS);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][0]).toBe(CERTS_URL);
  });

  it("SignalProvided_PassesSignalToFetch", async () => {
    // Arrange
    const { cache, fetch } = createFixture();
    const { signal } = new AbortController();

    // Act
    await cache.getKeys({ signal });

    // Assert
    expect(fetch.mock.calls[0][1]).toEqual({ signal });
  });

  it.each([
    ["MaxAgeHeader", "public, max-age=300", 299_000],
    ["NoMaxAgeUsesDefaultLifetime", undefined, 59_000],
  ])("%s_SecondCallWithinLifetime_DoesNotFetchAgain", async (_scenario, cacheControl, elapsed) => {
    // Arrange
    const { cache, fetch, state } = createFixture({
      fetchImpl: async () => certsResponse(cacheControl),
    });
    await cache.getKeys();
    state.now += elapsed;

    // Act
    const keys = await cache.getKeys();

    // Assert
    expect(keys).toEqual(KEYS);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    ["MaxAgeHeader", "public, max-age=300", 300_000],
    ["NoMaxAgeUsesDefaultLifetime", undefined, 60_000],
    ["MaxAgeZero", "max-age=0", 0],
  ])("%s_CallAtExpiry_FetchesAgain", async (_scenario, cacheControl, elapsed) => {
    // Arrange
    const { cache, fetch, state } = createFixture({
      fetchImpl: async () => certsResponse(cacheControl),
    });
    await cache.getKeys();
    state.now += elapsed;

    // Act
    await cache.getKeys();

    // Assert
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["NetworkError", async () => Promise.reject(new Error("offline"))],
    ["NonOkStatus", async () => new Response("nope", { status: 500 })],
    ["NonJsonBody", async () => new Response("<html>", { status: 200 })],
    ["BodyWithoutKeys", async () => Response.json({ keys: "x" })],
  ])("%s_NothingCached_ThrowsKeyFetchError", async (_scenario, fetchImpl) => {
    // Arrange
    const { cache } = createFixture({ fetchImpl });

    // Act / Assert
    await expect(cache.getKeys()).rejects.toBeInstanceOf(KeyFetchError);
  });

  it("RefreshFailsWithExpiredCache_ReturnsStaleKeysAndWarns", async () => {
    // Arrange
    const responses = [certsResponse("max-age=10"), new Response("down", { status: 503 })];
    const { cache, logger, state } = createFixture({ fetchImpl: async () => responses.shift() });
    await cache.getKeys();
    state.now += 10_000;

    // Act
    const keys = await cache.getKeys();

    // Assert
    expect(keys).toEqual(KEYS);
    expect(logger.warn).toHaveBeenCalledOnce();
  });
});
