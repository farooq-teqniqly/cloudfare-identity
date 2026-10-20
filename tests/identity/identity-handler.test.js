import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createIdentityHandler } from "../../src/identity/identity-handler.js";
import { KeyFetchError } from "../../src/identity/key-cache.js";
import { createTokenVerifier } from "../../src/identity/token-verifier.js";
import { provisionUser } from "../../src/provisioning/provision-user.js";
import { registerApplication } from "../../src/provisioning/register-application.js";
import { createAccessSigner } from "../helpers/access-token.js";
import { openIdentityDatabase } from "../helpers/identity-database.js";

const TEAM_DOMAIN = "https://team.cloudflareaccess.com";
const ADMIN_AUDIENCE = "admin-aud";
const WORKOUT_AUDIENCE = "workout-aud";
const ADMIN_KEY = "admin-secret";
const WORKOUT_KEY = "workout-secret";
const NOW_MS = 1_800_000_000_000;
const NOW_SECONDS = NOW_MS / 1000;
const CREDENTIAL_SECRETS = {
  "Trainfree.Admin": "ADMIN_INTERNAL_KEY",
  "Trainfree.Workout": "WORKOUT_INTERNAL_KEY",
};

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
    audience: ADMIN_AUDIENCE,
    roles: ["Administrator", "User"],
  });
  await registerApplication({
    db: database.db,
    name: "Trainfree.Workout",
    audience: WORKOUT_AUDIENCE,
    roles: ["Administrator", "User"],
  });
});

afterAll(async () => {
  await database.dispose();
});

function provision(email, applicationName, roleName) {
  return provisionUser({ db: database.db, email, applicationName, roleName });
}

function claims(override = {}) {
  return {
    iss: TEAM_DOMAIN,
    aud: [ADMIN_AUDIENCE],
    exp: NOW_SECONDS + 600,
    email: "ada@example.com",
    ...override,
  };
}

async function requestFor({
  application = "Trainfree.Admin",
  credential = ADMIN_KEY,
  tokenClaims = claims(),
  token,
  via = "cookie",
  decoyCookieToken,
} = {}) {
  const headers = {};
  if (application !== null) {
    headers["X-Identity-Application"] = application;
  }
  if (credential !== null) {
    headers["X-Identity-Credential"] = credential;
  }
  const jwt = token ?? (tokenClaims === null ? undefined : await signer.sign(tokenClaims));
  if (jwt !== undefined) {
    headers[via === "header" ? "X-Identity-Token" : "Cookie"] =
      via === "header" ? jwt : `CF_Authorization=${jwt}`;
  }
  if (decoyCookieToken !== undefined) {
    headers.Cookie = `CF_Authorization=${decoyCookieToken}`;
  }
  return new Request("https://identity.example/v1/identity", { headers });
}

function createFixture({ getKeys, verifier, digest } = {}) {
  const logger = { warn: vi.fn() };
  const handler = createIdentityHandler({
    verifier:
      verifier ??
      createTokenVerifier({
        keyCache: { getKeys: vi.fn(getKeys ?? (async () => [signer.jwk])) },
        now: () => NOW_MS,
        teamDomain: TEAM_DOMAIN,
        logger,
      }),
    logger,
    credentialSecrets: CREDENTIAL_SECRETS,
    digest,
  });
  const env = { DB: database.db, ADMIN_INTERNAL_KEY: ADMIN_KEY, WORKOUT_INTERNAL_KEY: WORKOUT_KEY };
  return { handler, env, logger };
}

async function expectJsonError(response, status) {
  expect(response.status).toBe(status);
  expect(response.headers.get("Content-Type")).toContain("application/json");
  expect(await response.json()).toEqual({ error: expect.any(String) });
}

describe("createIdentityHandler", () => {
  it.each([
    ["MissingOptions", undefined, /verifier must/],
    ["VerifierWithoutVerify", { verifier: {}, logger: { warn: vi.fn() } }, /verifier must/],
    ["LoggerWithoutWarn", { verifier: { verify: vi.fn() }, logger: {} }, /logger must/],
  ])("%s_ThrowsTypeErrorNamingTheParameter", (_scenario, options, message) => {
    // Arrange / Act / Assert
    expect(() => createIdentityHandler(options)).toThrow(message);
  });
});

describe("IdentityHandler.handle", () => {
  it.each([
    ["RequestNotARequest", {}, { DB: {} }, /request must/],
    ["EnvMissing", new Request("https://identity.example/v1/identity"), undefined, /env must/],
    [
      "DatabaseWithoutPrepare",
      new Request("https://identity.example/v1/identity"),
      { DB: {} },
      /env\.DB must/,
    ],
  ])("%s_ThrowsTypeErrorNamingTheParameter", async (_scenario, request, env, message) => {
    // Arrange
    const { handler } = createFixture();

    // Act / Assert
    await expect(handler.handle(request, env)).rejects.toThrow(message);
  });

  it("ProvisionedUserWithAccess_Returns200WithEmailUserIdAndRole", async () => {
    // Arrange
    const { userId } = await provision("ada@example.com", "Trainfree.Admin", "Administrator");
    const { handler, env } = createFixture();

    // Act
    const response = await handler.handle(await requestFor(), env);

    // Assert
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("application/json");
    expect(await response.json()).toEqual({
      email: "ada@example.com",
      userId,
      role: "Administrator",
    });
  });

  it("TokenInIdentityTokenHeaderWithoutCookie_Returns200", async () => {
    // Arrange
    const { userId } = await provision("ada@example.com", "Trainfree.Admin", "Administrator");
    const { handler, env } = createFixture();

    // Act
    const response = await handler.handle(await requestFor({ via: "header" }), env);

    // Assert
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      email: "ada@example.com",
      userId,
      role: "Administrator",
    });
  });

  it("HeaderAndCookieBothPresent_AuthenticatesTheHeaderToken", async () => {
    // Arrange
    await provision("ada@example.com", "Trainfree.Admin", "Administrator");
    const accessOwnToken = await signer.sign(claims({ aud: ["identity-app-aud"] }));
    const { handler, env } = createFixture();
    const request = await requestFor({ via: "header", decoyCookieToken: accessOwnToken });

    // Act
    const response = await handler.handle(request, env);

    // Assert
    expect(response.status).toBe(200);
    expect((await response.json()).email).toBe("ada@example.com");
  });

  it("EmptyHeaderWithCookie_FallsBackToTheCookieToken", async () => {
    // Arrange
    await provision("ada@example.com", "Trainfree.Admin", "Administrator");
    const { handler, env } = createFixture();
    const request = await requestFor();
    request.headers.set("X-Identity-Token", "");

    // Act
    const response = await handler.handle(request, env);

    // Assert
    expect(response.status).toBe(200);
  });

  it("NeitherHeaderNorCookie_Returns401WithJsonError", async () => {
    // Arrange
    const { handler, env } = createFixture();

    // Act
    const response = await handler.handle(await requestFor({ tokenClaims: null }), env);

    // Assert
    await expectJsonError(response, 401);
  });

  it("SamePersonInTwoApplications_EachApplicationGetsItsOwnRoleAndTheSameUserId", async () => {
    // Arrange
    await provision("ada@example.com", "Trainfree.Admin", "Administrator");
    await provision("ada@example.com", "Trainfree.Workout", "User");
    const { handler, env } = createFixture();

    // Act
    const admin = await (await handler.handle(await requestFor(), env)).json();
    const workout = await (
      await handler.handle(
        await requestFor({
          application: "Trainfree.Workout",
          credential: WORKOUT_KEY,
          tokenClaims: claims({ aud: [WORKOUT_AUDIENCE] }),
        }),
        env,
      )
    ).json();

    // Assert
    expect(admin.role).toBe("Administrator");
    expect(workout.role).toBe("User");
    expect(workout.userId).toBe(admin.userId);
  });

  it("TokenWithLoginNonce_IncludesSessionIdThatIsNotTheRawNonce", async () => {
    // Arrange
    await provision("ada@example.com", "Trainfree.Admin", "User");
    const { handler, env } = createFixture();
    const request = await requestFor({ tokenClaims: claims({ identity_nonce: "raw-nonce" }) });

    // Act
    const body = await (await handler.handle(request, env)).json();

    // Assert
    expect(body.sessionId).toMatch(/^[0-9a-f]{32}$/);
    expect(body.sessionId).not.toBe("raw-nonce");
  });

  it("TokenWithoutLoginNonce_OmitsSessionId", async () => {
    // Arrange
    await provision("ada@example.com", "Trainfree.Admin", "User");
    const { handler, env } = createFixture();

    // Act
    const body = await (await handler.handle(await requestFor(), env)).json();

    // Assert
    expect(Object.keys(body).toSorted()).toEqual(["email", "role", "userId"]);
  });

  it("SessionIdDerivationFails_Returns200WithoutSessionIdAndLogsWarning", async () => {
    // Arrange
    await provision("ada@example.com", "Trainfree.Admin", "User");
    const { handler, env, logger } = createFixture({
      verifier: {
        verify: async () => ({ ok: true, claims: claims({ identity_nonce: "raw-nonce" }) }),
      },
      digest: async () => {
        throw new Error("digest unavailable");
      },
    });

    // Act
    const response = await handler.handle(await requestFor(), env);

    // Assert
    expect(response.status).toBe(200);
    expect(Object.keys(await response.json()).toSorted()).toEqual(["email", "role", "userId"]);
    expect(logger.warn).toHaveBeenCalledWith("session id could not be derived", {
      message: "digest unavailable",
    });
  });

  it("TwoLoginsShareIdentifierAcrossProviders_ReturnsTheCloudflareAccessRole", async () => {
    // Arrange
    await provision("ada@example.com", "Trainfree.Admin", "User");
    const { db } = database;
    await db.batch([
      db.prepare("INSERT INTO users (id) VALUES ('USR-0THER0')"),
      db.prepare(
        `INSERT INTO logins (user_id, provider_name, provider_identifier)
         VALUES ('USR-0THER0', 'OtherProvider', 'ada@example.com')`,
      ),
      db.prepare(
        `INSERT INTO access (user_id, application_id, role_id)
         SELECT 'USR-0THER0', a.id, r.id FROM applications a JOIN roles r ON r.application_id = a.id
         WHERE a.name = 'Trainfree.Admin' AND r.name = 'Administrator'`,
      ),
    ]);
    const { handler, env } = createFixture();

    // Act
    const body = await (await handler.handle(await requestFor(), env)).json();

    // Assert
    expect(body.role).toBe("User");
  });

  it("RoleChangedBetweenCalls_SecondCallReturnsNewRole", async () => {
    // Arrange
    await provision("ada@example.com", "Trainfree.Admin", "User");
    const { handler, env } = createFixture();
    const first = await (await handler.handle(await requestFor(), env)).json();

    // Act
    await database.db
      .prepare(
        `UPDATE access SET role_id = (
           SELECT r.id FROM roles r WHERE r.application_id = access.application_id
             AND r.name = 'Administrator')`,
      )
      .run();
    const second = await (await handler.handle(await requestFor(), env)).json();

    // Assert
    expect(first.role).toBe("User");
    expect(second.role).toBe("Administrator");
  });

  it("UnknownLogin_Returns403Json", async () => {
    // Arrange
    const { handler, env } = createFixture();

    // Act
    const response = await handler.handle(await requestFor(), env);

    // Assert
    await expectJsonError(response, 403);
  });

  it("UserWithAccessOnlyToAnotherApplication_Returns403Json", async () => {
    // Arrange
    await provision("ada@example.com", "Trainfree.Workout", "User");
    const { handler, env } = createFixture();

    // Act
    const response = await handler.handle(await requestFor(), env);

    // Assert
    await expectJsonError(response, 403);
  });

  it("UnknownLoginAndNoAccess_ReturnIdenticalBodies", async () => {
    // Arrange
    await provision("grace@example.com", "Trainfree.Workout", "User");
    const { handler, env } = createFixture();

    // Act
    const unknown = await handler.handle(await requestFor(), env);
    const noAccess = await handler.handle(
      await requestFor({ tokenClaims: claims({ email: "grace@example.com" }) }),
      env,
    );

    // Assert
    expect(await noAccess.json()).toEqual(await unknown.json());
  });

  it.each([
    ["MissingCredential", { credential: null }],
    ["WrongCredential", { credential: "nope" }],
    ["UnknownApplication", { application: "Nope" }],
    ["OtherApplicationsCredential", { credential: WORKOUT_KEY }],
  ])("%s_Returns404JsonWithoutEvaluatingTheToken", async (_scenario, override) => {
    // Arrange
    await provision("ada@example.com", "Trainfree.Admin", "User");
    const getKeys = vi.fn(async () => [signer.jwk]);
    const { handler, env } = createFixture({ getKeys });

    // Act
    const response = await handler.handle(await requestFor(override), env);

    // Assert
    await expectJsonError(response, 404);
    expect(getKeys).not.toHaveBeenCalled();
  });

  it("CredentialMapNamesUnregisteredApplication_Returns404Json", async () => {
    // Arrange
    const verify = vi.fn();
    const handler = createIdentityHandler({
      verifier: { verify },
      logger: { warn: vi.fn() },
      credentialSecrets: { Ghost: "GHOST_KEY" },
    });
    const request = await requestFor({ application: "Ghost", credential: "ghost-secret" });

    // Act
    const response = await handler.handle(request, {
      DB: database.db,
      GHOST_KEY: "ghost-secret",
    });

    // Assert
    await expectJsonError(response, 404);
    expect(verify).not.toHaveBeenCalled();
  });

  it.each([
    ["MissingToken", { tokenClaims: null }],
    ["MalformedToken", { token: "not-a-token" }],
    ["ExpiredToken", { tokenClaims: claims({ exp: NOW_SECONDS - 1 }) }],
    ["WrongIssuer", { tokenClaims: claims({ iss: "https://evil.cloudflareaccess.com" }) }],
    ["AudienceOfAnotherApplication", { tokenClaims: claims({ aud: [WORKOUT_AUDIENCE] }) }],
    ["MissingEmailClaim", { tokenClaims: claims({ email: undefined }) }],
  ])("%s_Returns401Json", async (_scenario, override) => {
    // Arrange
    await provision("ada@example.com", "Trainfree.Admin", "User");
    const { handler, env, logger } = createFixture();

    // Act
    const response = await handler.handle(await requestFor(override), env);

    // Assert
    await expectJsonError(response, 401);
    expect(logger.warn).toHaveBeenCalled();
  });

  it("SigningKeysUnavailable_Returns503Json", async () => {
    // Arrange
    const { handler, env } = createFixture({
      getKeys: async () => {
        throw new KeyFetchError("down");
      },
    });

    // Act
    const response = await handler.handle(await requestFor(), env);

    // Assert
    await expectJsonError(response, 503);
  });

  it.each([
    ["ApplicationLookup", /FROM applications/],
    ["RoleLookup", /FROM logins/],
  ])("%sFails_Returns503JsonAndLogsWarning", async (_scenario, failingQuery) => {
    // Arrange
    await provision("ada@example.com", "Trainfree.Admin", "User");
    const db = {
      prepare: (sql) => {
        if (failingQuery.test(sql)) {
          throw new Error("D1 unavailable");
        }
        return database.db.prepare(sql);
      },
      batch: database.db.batch.bind(database.db),
    };
    const { handler, env, logger } = createFixture();

    // Act
    const response = await handler.handle(await requestFor(), { ...env, DB: db });

    // Assert
    await expectJsonError(response, 503);
    expect(logger.warn).toHaveBeenCalledWith("data store lookup failed", {
      message: "D1 unavailable",
    });
  });

  it("DataStoreNeverAnswers_Returns503Json", async () => {
    // Arrange
    vi.useFakeTimers();
    try {
      const hanging = {
        prepare: () => ({ bind: () => ({ first: () => new Promise(() => {}) }) }),
        batch: vi.fn(),
      };
      const { handler, env } = createFixture();
      const request = await requestFor();

      // Act
      const pending = handler.handle(request, { ...env, DB: hanging });
      await vi.advanceTimersByTimeAsync(10_000);
      const response = await pending;

      // Assert
      await expectJsonError(response, 503);
    } finally {
      vi.useRealTimers();
    }
  });
});
