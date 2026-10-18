import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createKeyCache, KeyFetchError } from "../../src/identity/key-cache.js";
import { createAccessSigner } from "../helpers/access-token.js";

let goodKey;
let otherGoodKey;
let teamCounter = 0;

beforeAll(async () => {
  goodKey = (await createAccessSigner("key-1")).jwk;
  otherGoodKey = (await createAccessSigner("key-2")).jwk;
});

function certsResponse(keys, cacheControl) {
  const headers = cacheControl === undefined ? {} : { "Cache-Control": cacheControl };
  return Response.json({ keys }, { headers });
}

function createFakeCache(state) {
  const entries = new Map();
  return {
    entries,
    match: vi.fn(async (request) => {
      const entry = entries.get(request.url);
      return entry !== undefined && state.now < entry.expiresAt
        ? entry.response.clone()
        : undefined;
    }),
    put: vi.fn(async (request, response) => {
      const maxAge = /max-age=(\d+)/.exec(response.headers.get("Cache-Control") ?? "");
      if (maxAge !== null) {
        entries.set(request.url, {
          response,
          expiresAt: state.now + Number(maxAge[1]) * 1000,
        });
      }
    }),
  };
}

function createFixture({ fetchImpl } = {}) {
  teamCounter += 1;
  const domain = `https://team${teamCounter}.cloudflareaccess.com`;
  const state = { now: 1_000_000 };
  const fetch = vi.fn(fetchImpl ?? (async () => certsResponse([goodKey], "public, max-age=300")));
  const logger = { warn: vi.fn() };
  const cache = createFakeCache(state);
  const keyCache = createKeyCache({
    fetch,
    cache,
    now: () => state.now,
    teamDomain: domain,
    logger,
  });
  return { keyCache, fetch, logger, state, cache, certsUrl: `${domain}/cdn-cgi/access/certs` };
}

describe("createKeyCache", () => {
  it.each([
    ["MissingFetch", { fetch: undefined }, /fetch must/],
    ["MissingCache", { cache: undefined }, /cache must/],
    ["CacheWithoutPut", { cache: { match: vi.fn() } }, /cache must/],
    ["MissingNow", { now: undefined }, /now must/],
    ["BlankTeamDomain", { teamDomain: " " }, /teamDomain must/],
    ["NonStringTeamDomain", { teamDomain: 3 }, /teamDomain must/],
    ["LoggerWithoutWarn", { logger: {} }, /logger must/],
  ])("%s_ThrowsTypeErrorNamingTheParameter", (_scenario, override, message) => {
    // Arrange
    const options = {
      fetch: vi.fn(),
      cache: { match: vi.fn(), put: vi.fn() },
      now: () => 0,
      teamDomain: "https://team.cloudflareaccess.com",
      logger: { warn: vi.fn() },
      ...override,
    };

    // Act / Assert
    expect(() => createKeyCache(options)).toThrow(TypeError);
    expect(() => createKeyCache(options)).toThrow(message);
  });
});

describe("KeyCache.getKeys", () => {
  it("EmptyCache_FetchesCertsUrlStoresAndReturnsKeys", async () => {
    // Arrange
    const { keyCache, fetch, cache, certsUrl } = createFixture();

    // Act
    const keys = await keyCache.getKeys();

    // Assert
    expect(keys).toEqual([goodKey]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][0]).toBe(certsUrl);
    expect(cache.entries.has(certsUrl)).toBe(true);
  });

  it("CachedWithinLifetime_DoesNotFetchAgain", async () => {
    // Arrange
    const { keyCache, fetch, state } = createFixture();
    await keyCache.getKeys();
    state.now += 299_000;

    // Act
    const keys = await keyCache.getKeys();

    // Assert
    expect(keys).toEqual([goodKey]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("CacheEntryExpired_FetchesAgain", async () => {
    // Arrange
    const { keyCache, fetch, state } = createFixture();
    await keyCache.getKeys();
    state.now += 300_000;

    // Act
    await keyCache.getKeys();

    // Assert
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["NetworkError", async () => Promise.reject(new Error("offline"))],
    ["NonOkStatus", async () => new Response("nope", { status: 500 })],
    ["NonJsonBody", async () => new Response("<html>", { status: 200 })],
    ["BodyWithoutKeys", async () => Response.json({ keys: "x" })],
    ["EmptyKeysArray", async () => certsResponse([], "max-age=300")],
    ["NoUsableKeys", async () => certsResponse([null, { kid: "k", kty: "RSA" }], "max-age=300")],
  ])("%s_NothingCached_ThrowsKeyFetchError", async (_scenario, fetchImpl) => {
    // Arrange
    const { keyCache } = createFixture({ fetchImpl });

    // Act / Assert
    await expect(keyCache.getKeys()).rejects.toBeInstanceOf(KeyFetchError);
  });

  it("FetchFailsAfterCacheExpired_ThrowsKeyFetchErrorInsteadOfServingExpiredKeys", async () => {
    // Arrange
    const responses = [
      certsResponse([goodKey], "max-age=10"),
      new Response("down", { status: 503 }),
    ];
    const { keyCache, state } = createFixture({ fetchImpl: async () => responses.shift() });
    await keyCache.getKeys();
    state.now += 10_000;

    // Act / Assert
    await expect(keyCache.getKeys()).rejects.toBeInstanceOf(KeyFetchError);
  });

  it("FailedFetch_NextCallFetchesAgain", async () => {
    // Arrange
    const responses = [
      new Response("down", { status: 503 }),
      certsResponse([goodKey], "max-age=300"),
    ];
    const { keyCache, fetch } = createFixture({ fetchImpl: async () => responses.shift() });
    await expect(keyCache.getKeys()).rejects.toBeInstanceOf(KeyFetchError);

    // Act
    const keys = await keyCache.getKeys();

    // Assert
    expect(keys).toEqual([goodKey]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("SomeKeysUnusable_ReturnsOnlyUsableKeysAndCachesForSixtySeconds", async () => {
    // Arrange
    const malformed = [null, { kid: "no-material", kty: "RSA", e: "AQAB" }, { kty: "RSA" }];
    const { keyCache, fetch, state } = createFixture({
      fetchImpl: async () => certsResponse([...malformed, goodKey], "public, max-age=3600"),
    });

    // Act
    const keys = await keyCache.getKeys();
    state.now += 59_000;
    await keyCache.getKeys();
    const fetchesWithinMinute = fetch.mock.calls.length;
    state.now += 1_000;
    await keyCache.getKeys();

    // Assert
    expect(keys).toEqual([goodKey]);
    expect(fetchesWithinMinute).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("CachedDocumentInvalid_WarnsAndRefetches", async () => {
    // Arrange
    const { keyCache, fetch, logger, cache, certsUrl } = createFixture();
    cache.entries.set(certsUrl, {
      response: Response.json({ keys: [null] }),
      expiresAt: Number.POSITIVE_INFINITY,
    });

    // Act
    const keys = await keyCache.getKeys();

    // Assert
    expect(keys).toEqual([goodKey]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledWith(
      "cached signing keys are unusable",
      expect.any(Object),
    );
  });

  it("CacheMatchThrows_WarnsAndFetches", async () => {
    // Arrange
    const { keyCache, fetch, logger, cache } = createFixture();
    cache.match.mockRejectedValueOnce(new Error("cache down"));

    // Act
    const keys = await keyCache.getKeys();

    // Assert
    expect(keys).toEqual([goodKey]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it("ConcurrentCallsOnEmptyCache_ShareOneFetch", async () => {
    // Arrange
    const { keyCache, fetch } = createFixture();

    // Act
    const results = await Promise.all([keyCache.getKeys(), keyCache.getKeys(), keyCache.getKeys()]);

    // Assert
    expect(fetch).toHaveBeenCalledOnce();
    expect(results).toEqual([[goodKey], [goodKey], [goodKey]]);
  });

  it("CallerAbortsWhileOtherCallerWaits_OtherCallerStillReceivesKeys", async () => {
    // Arrange
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const { keyCache, fetch } = createFixture({
      fetchImpl: async () => {
        await gate;
        return certsResponse([goodKey], "public, max-age=300");
      },
    });
    const controller = new AbortController();
    const aborted = keyCache.getKeys({ signal: controller.signal });
    const other = keyCache.getKeys();

    // Act
    controller.abort();
    release();

    // Assert
    await expect(aborted).rejects.toThrow(KeyFetchError);
    await expect(other).resolves.toEqual([goodKey]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("SignalAlreadyAborted_ThrowsKeyFetchErrorWithoutFetching", async () => {
    // Arrange
    const { keyCache, fetch } = createFixture();
    const controller = new AbortController();
    controller.abort();

    // Act / Assert
    await expect(keyCache.getKeys({ signal: controller.signal })).rejects.toThrow(KeyFetchError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("ResponseWithoutCacheControl_ReusesKeysForSixtySeconds", async () => {
    // Arrange
    const { keyCache, fetch, state } = createFixture({
      fetchImpl: async () => certsResponse([goodKey]),
    });
    await keyCache.getKeys();
    state.now += 59_000;
    await keyCache.getKeys();
    const fetchesWithinMinute = fetch.mock.calls.length;
    state.now += 1_000;

    // Act
    await keyCache.getKeys();

    // Assert
    expect(fetchesWithinMinute).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("SomeKeysUnusableWithShortLifetime_ExpiresAtTheUpstreamLifetime", async () => {
    // Arrange
    const { keyCache, fetch, state } = createFixture({
      fetchImpl: async () => certsResponse([null, goodKey], "public, max-age=10"),
    });
    await keyCache.getKeys();
    state.now += 10_000;

    // Act
    await keyCache.getKeys();

    // Assert
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(["no-store", "private, max-age=300", "no-cache"])(
    "NonCacheableResponse_%s_ReturnsKeysWithoutStoring",
    async (cacheControl) => {
      // Arrange
      const { keyCache, cache } = createFixture({
        fetchImpl: async () => certsResponse([goodKey], cacheControl),
      });

      // Act
      const keys = await keyCache.getKeys();

      // Assert
      expect(keys).toEqual([goodKey]);
      expect(cache.put).not.toHaveBeenCalled();
    },
  );

  it("QuotedMaxAgeZero_DoesNotRetainTheKeys", async () => {
    // Arrange
    const { keyCache, fetch } = createFixture({
      fetchImpl: async () => certsResponse([goodKey], 'public, max-age="0"'),
    });
    await keyCache.getKeys();

    // Act
    await keyCache.getKeys();

    // Assert
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("ResponseWithAge_StoresOnlyTheRemainingLifetime", async () => {
    // Arrange
    const { keyCache, fetch, state } = createFixture({
      fetchImpl: async () =>
        Response.json(
          { keys: [goodKey] },
          { headers: { "Cache-Control": "public, max-age=300", Age: "299" } },
        ),
    });
    await keyCache.getKeys();
    state.now += 1_000;

    // Act
    await keyCache.getKeys();

    // Assert
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("ResponseWithAgeAndNoMaxAge_StoresOnlyTheRemainingDefaultLifetime", async () => {
    // Arrange
    const { keyCache, fetch, state } = createFixture({
      fetchImpl: async () => Response.json({ keys: [goodKey] }, { headers: { Age: "59" } }),
    });
    await keyCache.getKeys();
    state.now += 2_000;

    // Act
    await keyCache.getKeys();

    // Assert
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("ExtensionDirectiveContainingMaxAge_FallsBackToDefaultLifetime", async () => {
    // Arrange
    const { keyCache, fetch, state } = createFixture({
      fetchImpl: async () => certsResponse([goodKey], "public, x-max-age=3600"),
    });
    await keyCache.getKeys();
    state.now += 61_000;

    // Act
    await keyCache.getKeys();

    // Assert
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("CachePutRejects_WarnsAndReturnsFetchedKeys", async () => {
    // Arrange
    const { keyCache, cache, logger } = createFixture();
    cache.put.mockRejectedValue(new Error("quota exceeded"));

    // Act
    const keys = await keyCache.getKeys();

    // Assert
    expect(keys).toEqual([goodKey]);
    expect(logger.warn).toHaveBeenCalledWith("signing keys could not be cached", {
      message: "quota exceeded",
    });
  });
});

describe("KeyCache.getKeys forceRefresh", () => {
  it("UnstoredKeysPastTheirRemainingLifetimeInsideCooldown_AreNotReused", async () => {
    // Arrange
    const responses = [
      certsResponse([goodKey], "public, max-age=300"),
      new Response(JSON.stringify({ keys: [otherGoodKey] }), {
        headers: { "Cache-Control": "public, max-age=300", Age: "299" },
      }),
    ];
    const { keyCache, fetch, cache, state } = createFixture({
      fetchImpl: async () => responses.shift(),
    });
    await keyCache.getKeys();
    cache.put.mockRejectedValue(new Error("quota exceeded"));
    const refreshed = await keyCache.getKeys({ forceRefresh: true });
    state.now += 2000;

    // Act
    const keys = await keyCache.getKeys({ forceRefresh: true });

    // Assert
    expect(refreshed).toEqual([otherGoodKey]);
    expect(keys).toEqual([goodKey]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("ForceRefresh_SkipsCacheAndReturnsNewKeys", async () => {
    // Arrange
    const responses = [
      certsResponse([goodKey], "max-age=300"),
      certsResponse([goodKey, otherGoodKey], "max-age=300"),
    ];
    const { keyCache, fetch } = createFixture({ fetchImpl: async () => responses.shift() });
    await keyCache.getKeys();

    // Act
    const keys = await keyCache.getKeys({ forceRefresh: true });

    // Assert
    expect(keys).toEqual([goodKey, otherGoodKey]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("ConcurrentForcedRefreshes_ShareOneFetch", async () => {
    // Arrange
    const { keyCache, fetch } = createFixture();

    // Act
    await Promise.all([
      keyCache.getKeys({ forceRefresh: true }),
      keyCache.getKeys({ forceRefresh: true }),
    ]);

    // Assert
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("RepeatedForcedRefreshWithinCooldown_ReusesOutcome", async () => {
    // Arrange
    const { keyCache, fetch, state } = createFixture();
    await keyCache.getKeys({ forceRefresh: true });
    state.now += 4_999;

    // Act
    await keyCache.getKeys({ forceRefresh: true });

    // Assert
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("ForcedRefreshAfterCooldown_FetchesAgain", async () => {
    // Arrange
    const { keyCache, fetch, state } = createFixture();
    await keyCache.getKeys({ forceRefresh: true });
    state.now += 5_000;

    // Act
    await keyCache.getKeys({ forceRefresh: true });

    // Assert
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("FailedForcedRefreshWithinCooldown_RepeatsTheFailureWithoutFetching", async () => {
    // Arrange
    const { keyCache, fetch } = createFixture({
      fetchImpl: async () => new Response("down", { status: 503 }),
    });
    await expect(keyCache.getKeys({ forceRefresh: true })).rejects.toBeInstanceOf(KeyFetchError);

    // Act / Assert
    await expect(keyCache.getKeys({ forceRefresh: true })).rejects.toBeInstanceOf(KeyFetchError);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("ForcedRefreshInsideCooldownAfterKeyRotation_ReturnsCurrentKeysNotSupersededOnes", async () => {
    // Arrange
    const responses = [
      certsResponse([goodKey], "max-age=1"),
      certsResponse([otherGoodKey], "max-age=300"),
    ];
    const { keyCache, fetch, state } = createFixture({ fetchImpl: async () => responses.shift() });
    await keyCache.getKeys({ forceRefresh: true });
    state.now += 2_000;
    await keyCache.getKeys();

    // Act
    const keys = await keyCache.getKeys({ forceRefresh: true });

    // Assert
    expect(keys).toEqual([otherGoodKey]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("NonCacheableRotationInsideCooldown_ReturnsTheRotatedKeysNotTheCachedOnes", async () => {
    // Arrange
    const responses = [
      certsResponse([goodKey], "public, max-age=300"),
      certsResponse([otherGoodKey], "no-store"),
    ];
    const { keyCache, fetch, state } = createFixture({ fetchImpl: async () => responses.shift() });
    await keyCache.getKeys();
    await keyCache.getKeys({ forceRefresh: true });
    state.now += 1_000;

    // Act
    const keys = await keyCache.getKeys({ forceRefresh: true });

    // Assert
    expect(keys).toEqual([otherGoodKey]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("ForcedRefreshOverlappingOrdinaryLoad_ShareOneFetch", async () => {
    // Arrange
    const { keyCache, fetch } = createFixture();

    // Act
    await Promise.all([keyCache.getKeys(), keyCache.getKeys({ forceRefresh: true })]);

    // Assert
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("ForcedRefreshSignalAlreadyAborted_ThrowsKeyFetchErrorWithoutFetching", async () => {
    // Arrange
    const { keyCache, fetch } = createFixture();
    const controller = new AbortController();
    controller.abort();

    // Act / Assert
    await expect(
      keyCache.getKeys({ forceRefresh: true, signal: controller.signal }),
    ).rejects.toThrow(KeyFetchError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("TwoInstancesForSameTeamDomain_EachForcedRefreshUsesItsOwnFetch", async () => {
    // Arrange
    const first = createFixture();
    const state = { now: 1_000_000 };
    const secondFetch = vi.fn(async () => certsResponse([otherGoodKey], "max-age=300"));
    const second = createKeyCache({
      fetch: secondFetch,
      cache: createFakeCache(state),
      now: () => state.now,
      teamDomain: first.certsUrl.replace("/cdn-cgi/access/certs", ""),
      logger: { warn: vi.fn() },
    });
    await first.keyCache.getKeys({ forceRefresh: true });

    // Act
    const keys = await second.getKeys({ forceRefresh: true });

    // Assert
    expect(keys).toEqual([otherGoodKey]);
    expect(secondFetch).toHaveBeenCalledOnce();
  });
});

describe("KeyCache.getKeys timeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("KeyEndpointNeverResponds_ThrowsKeyFetchErrorAfterTimeout", async () => {
    // Arrange
    vi.useFakeTimers();
    const hangUntilAborted = (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    const { keyCache } = createFixture({ fetchImpl: hangUntilAborted });
    const outcome = expect(keyCache.getKeys()).rejects.toBeInstanceOf(KeyFetchError);

    // Act
    await vi.advanceTimersByTimeAsync(10_000);

    // Assert
    await outcome;
  });

  it("TimedOutWriteFinishesAfterRetry_CacheKeepsTheNewerKeys", async () => {
    // Arrange
    vi.useFakeTimers();
    const responses = [
      certsResponse([goodKey], "max-age=300"),
      certsResponse([otherGoodKey], "max-age=300"),
    ];
    const { keyCache, cache, state } = createFixture({ fetchImpl: async () => responses.shift() });
    const store = cache.put.getMockImplementation();
    let releaseFirstWrite;
    cache.put.mockImplementationOnce(async (request, response) => {
      await new Promise((resolve) => {
        releaseFirstWrite = resolve;
      });
      await store(request, response);
    });
    const firstOutcome = expect(keyCache.getKeys()).rejects.toBeInstanceOf(KeyFetchError);
    await vi.advanceTimersByTimeAsync(6_000);
    await firstOutcome;
    const retry = keyCache.getKeys();

    // Act
    await vi.advanceTimersByTimeAsync(100);
    releaseFirstWrite();
    await retry;
    state.now += 1_000;

    // Assert
    await expect(keyCache.getKeys()).resolves.toEqual([otherGoodKey]);
  });

  it("CacheWriteNeverSettles_ThrowsKeyFetchErrorAfterTimeout", async () => {
    // Arrange
    vi.useFakeTimers();
    const { keyCache, cache } = createFixture();
    cache.put.mockImplementation(() => new Promise(() => {}));
    const outcome = expect(keyCache.getKeys()).rejects.toBeInstanceOf(KeyFetchError);

    // Act
    await vi.advanceTimersByTimeAsync(10_000);

    // Assert
    await outcome;
  });
});
