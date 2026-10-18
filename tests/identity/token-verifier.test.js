import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { KeyFetchError } from "../../src/identity/key-cache.js";
import { createTokenVerifier } from "../../src/identity/token-verifier.js";
import { base64url, createAccessSigner } from "../helpers/access-token.js";

const TEAM_DOMAIN = "https://team.cloudflareaccess.com";
const AUDIENCE = "admin-aud";
const NOW_MS = 1_800_000_000_000;
const NOW_SECONDS = NOW_MS / 1000;

let signer;
let otherSigner;

beforeAll(async () => {
  signer = await createAccessSigner("key-1");
  otherSigner = await createAccessSigner("key-1");
});

function validClaims(override = {}) {
  return {
    iss: TEAM_DOMAIN,
    aud: [AUDIENCE],
    exp: NOW_SECONDS + 600,
    email: "ada@example.com",
    ...override,
  };
}

function createFixture({ getKeys } = {}) {
  const keyCache = { getKeys: vi.fn(getKeys ?? (async () => [signer.jwk])) };
  const logger = { warn: vi.fn() };
  const verifier = createTokenVerifier({
    keyCache,
    now: () => NOW_MS,
    teamDomain: TEAM_DOMAIN,
    logger,
  });
  return { verifier, keyCache, logger };
}

async function expectJsonError(result, status) {
  expect(result.ok).toBe(false);
  expect(result.response.status).toBe(status);
  expect(result.response.headers.get("Content-Type")).toContain("application/json");
  expect(await result.response.json()).toEqual({ error: expect.any(String) });
}

describe("createTokenVerifier", () => {
  it.each([
    ["MissingKeyCache", { keyCache: undefined }, /keyCache must/],
    ["KeyCacheWithoutGetKeys", { keyCache: {} }, /keyCache must/],
    ["MissingNow", { now: undefined }, /now must/],
    ["BlankTeamDomain", { teamDomain: "" }, /teamDomain must/],
    ["LoggerWithoutWarn", { logger: {} }, /logger must/],
  ])("%s_ThrowsTypeErrorNamingTheParameter", (_scenario, override, message) => {
    // Arrange
    const options = {
      keyCache: { getKeys: vi.fn() },
      now: () => 0,
      teamDomain: TEAM_DOMAIN,
      logger: { warn: vi.fn() },
      ...override,
    };

    // Act / Assert
    expect(() => createTokenVerifier(options)).toThrow(TypeError);
    expect(() => createTokenVerifier(options)).toThrow(message);
  });
});

describe("TokenVerifier.verify", () => {
  it.each([
    ["MissingAudience", undefined],
    ["BlankAudience", " "],
  ])("%s_ThrowsTypeErrorNamingTheParameter", async (_scenario, audience) => {
    // Arrange
    const { verifier } = createFixture();
    const token = await signer.sign(validClaims());

    // Act / Assert
    await expect(verifier.verify(token, audience)).rejects.toThrow(/audience must/);
  });

  it("ValidToken_ReturnsClaims", async () => {
    // Arrange
    const { verifier } = createFixture();
    const token = await signer.sign(validClaims());

    // Act
    const result = await verifier.verify(token, AUDIENCE);

    // Assert
    expect(result).toEqual({ ok: true, claims: validClaims() });
  });

  it("AudContainingCallerAudienceAmongOthers_ReturnsClaims", async () => {
    // Arrange
    const { verifier } = createFixture();
    const token = await signer.sign(validClaims({ aud: ["other-aud", AUDIENCE, "third"] }));

    // Act
    const result = await verifier.verify(token, AUDIENCE);

    // Assert
    expect(result.ok).toBe(true);
  });

  it("NotBeforeInThePast_ReturnsClaims", async () => {
    // Arrange
    const { verifier } = createFixture();
    const token = await signer.sign(validClaims({ nbf: NOW_SECONDS - 60 }));

    // Act
    const result = await verifier.verify(token, AUDIENCE);

    // Assert
    expect(result.ok).toBe(true);
  });

  it.each([
    ["OnlyAnotherAppsAudience", { aud: ["other-aud"] }],
    ["AudienceIsSubstringOfEntry", { aud: [`${AUDIENCE}-2`] }],
    ["EmptyAudArray", { aud: [] }],
    ["AudAsBareStringMatchingCaller", { aud: AUDIENCE }],
    ["MissingAud", { aud: undefined }],
    ["ExpiredToken", { exp: NOW_SECONDS - 1 }],
    ["ExpiringExactlyNow", { exp: NOW_SECONDS }],
    ["MissingExp", { exp: undefined }],
    ["NonNumericExp", { exp: "soon" }],
    ["NotYetValid", { nbf: NOW_SECONDS + 60 }],
    ["WrongIssuer", { iss: "https://evil.cloudflareaccess.com" }],
    ["MissingIssuer", { iss: undefined }],
  ])("%s_Returns401Json", async (_scenario, override) => {
    // Arrange
    const { verifier } = createFixture();
    const token = await signer.sign(validClaims(override));

    // Act
    const result = await verifier.verify(token, AUDIENCE);

    // Assert
    await expectJsonError(result, 401);
  });

  it.each([
    ["MissingToken", undefined],
    ["NullToken", null],
    ["EmptyToken", ""],
    ["NoDots", "abc"],
    ["TwoSegments", "abc.def"],
    ["FourSegments", "a.b.c.d"],
    ["NonJsonHeader", `${base64url("nope")}.${base64url("{}")}.${base64url("sig")}`],
    ["NonJsonPayload", `${base64url("{}")}.${base64url("nope")}.${base64url("sig")}`],
    ["ArrayPayload", `${base64url("{}")}.${base64url("[]")}.${base64url("sig")}`],
  ])("%s_Returns401Json", async (_scenario, token) => {
    // Arrange
    const { verifier } = createFixture();

    // Act
    const result = await verifier.verify(token, AUDIENCE);

    // Assert
    await expectJsonError(result, 401);
  });

  it.each([
    ["AlgNone", { alg: "none" }],
    ["AlgHs256", { alg: "HS256" }],
    ["UnknownKid", { kid: "rotated-away" }],
    ["MissingKid", { kid: undefined }],
  ])("%s_Returns401Json", async (_scenario, header) => {
    // Arrange
    const { verifier } = createFixture();
    const token = await signer.sign(validClaims(), header);

    // Act
    const result = await verifier.verify(token, AUDIENCE);

    // Assert
    await expectJsonError(result, 401);
  });

  it("SignatureFromAnotherKey_Returns401Json", async () => {
    // Arrange
    const { verifier } = createFixture();
    const token = await otherSigner.sign(validClaims());

    // Act
    const result = await verifier.verify(token, AUDIENCE);

    // Assert
    await expectJsonError(result, 401);
  });

  it("TamperedPayload_Returns401Json", async () => {
    // Arrange
    const { verifier } = createFixture();
    const [header, , signature] = (await signer.sign(validClaims())).split(".");
    const forged = base64url(JSON.stringify(validClaims({ email: "root@example.com" })));

    // Act
    const result = await verifier.verify(`${header}.${forged}.${signature}`, AUDIENCE);

    // Assert
    await expectJsonError(result, 401);
  });

  it("KeyFetchFailsWithNoCache_Returns503Json", async () => {
    // Arrange
    const { verifier } = createFixture({
      getKeys: async () => Promise.reject(new KeyFetchError("down")),
    });
    const token = await signer.sign(validClaims());

    // Act
    const result = await verifier.verify(token, AUDIENCE);

    // Assert
    await expectJsonError(result, 503);
  });

  it("RejectedToken_LogsWarning", async () => {
    // Arrange
    const { verifier, logger } = createFixture();

    // Act
    await verifier.verify("abc", AUDIENCE);

    // Assert
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it("KeyFetchFailure_LogsWarning", async () => {
    // Arrange
    const { verifier, logger } = createFixture({
      getKeys: async () => Promise.reject(new KeyFetchError("down")),
    });
    const token = await signer.sign(validClaims());

    // Act
    await verifier.verify(token, AUDIENCE);

    // Assert
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it("SignalProvided_PassesSignalToKeyCache", async () => {
    // Arrange
    const { verifier, keyCache } = createFixture();
    const { signal } = new AbortController();
    const token = await signer.sign(validClaims());

    // Act
    await verifier.verify(token, AUDIENCE, { signal });

    // Assert
    expect(keyCache.getKeys).toHaveBeenCalledWith({ signal });
  });

  it("UnknownKidThenRotatedKeyAfterForcedRefresh_ReturnsClaims", async () => {
    // Arrange
    const { verifier, keyCache } = createFixture({
      getKeys: async ({ forceRefresh } = {}) =>
        forceRefresh ? [{ ...signer.jwk, kid: "rotated" }] : [signer.jwk],
    });
    const token = await signer.sign(validClaims(), { kid: "rotated" });

    // Act
    const result = await verifier.verify(token, AUDIENCE);

    // Assert
    expect(result.ok).toBe(true);
    expect(keyCache.getKeys).toHaveBeenCalledTimes(2);
    expect(keyCache.getKeys).toHaveBeenLastCalledWith({ signal: undefined, forceRefresh: true });
  });

  it("UnknownKidStillMissingAfterForcedRefresh_Returns401Json", async () => {
    // Arrange
    const { verifier, keyCache } = createFixture();
    const token = await signer.sign(validClaims(), { kid: "unknown" });

    // Act
    const result = await verifier.verify(token, AUDIENCE);

    // Assert
    await expectJsonError(result, 401);
    expect(keyCache.getKeys).toHaveBeenCalledTimes(2);
  });

  it("KnownKid_DoesNotForceRefresh", async () => {
    // Arrange
    const { verifier, keyCache } = createFixture();
    const token = await signer.sign(validClaims());

    // Act
    await verifier.verify(token, AUDIENCE);

    // Assert
    expect(keyCache.getKeys).toHaveBeenCalledOnce();
  });

  it("ForcedRefreshFails_Returns503Json", async () => {
    // Arrange
    const { verifier } = createFixture({
      getKeys: async ({ forceRefresh } = {}) =>
        forceRefresh ? Promise.reject(new KeyFetchError("down")) : [signer.jwk],
    });
    const token = await signer.sign(validClaims(), { kid: "unknown" });

    // Act
    const result = await verifier.verify(token, AUDIENCE);

    // Assert
    await expectJsonError(result, 503);
  });

  it("UnexpectedKeyCacheError_Propagates", async () => {
    // Arrange
    const { verifier } = createFixture({
      getKeys: async () => Promise.reject(new RangeError("unexpected")),
    });
    const token = await signer.sign(validClaims());

    // Act / Assert
    await expect(verifier.verify(token, AUDIENCE)).rejects.toThrow(RangeError);
  });
});

describe("TokenVerifier.verify without Buffer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("RuntimeLacksBuffer_ValidTokenStillVerifies", async () => {
    // Arrange
    const { verifier } = createFixture();
    const token = await signer.sign(validClaims());
    vi.stubGlobal("Buffer", undefined);

    // Act
    const result = await verifier.verify(token, AUDIENCE);

    // Assert
    expect(result.ok).toBe(true);
  });

  it.each([
    ["StandardAlphabetPlus", "ab+c"],
    ["StandardAlphabetSlash", "ab/c"],
    ["PaddingCharacter", "abcd=="],
    ["ImpossibleLength", "abcde"],
  ])("%s_InSignature_Returns401Json", async (_scenario, badSignature) => {
    // Arrange
    const { verifier } = createFixture();
    const [header, payload] = (await signer.sign(validClaims())).split(".");

    // Act
    const result = await verifier.verify(`${header}.${payload}.${badSignature}`, AUDIENCE);

    // Assert
    await expectJsonError(result, 401);
  });
});
