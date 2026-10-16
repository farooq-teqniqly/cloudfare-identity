import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCESS_PROVIDER_NAME, extractAccessIdentity } from "../../src/identity/provider.js";
import { provisionUser } from "../../src/provisioning/provision-user.js";
import { registerApplication } from "../../src/provisioning/register-application.js";
import { openIdentityDatabase } from "../helpers/identity-database.js";

let database;
let db;

beforeAll(async () => {
  database = await openIdentityDatabase();
  db = database.db;
});

beforeEach(async () => {
  await database.reset();
});

afterAll(async () => {
  await database.dispose();
});

describe("extractAccessIdentity", () => {
  it("ClaimsWithEmail_ReturnsAccessProviderAndEmailAsIdentifier", () => {
    // Arrange
    const claims = { email: "ada@example.com", sub: "abc" };

    // Act
    const identity = extractAccessIdentity(claims);

    // Assert
    expect(identity).toEqual({
      providerName: ACCESS_PROVIDER_NAME,
      providerIdentifier: "ada@example.com",
    });
  });

  it.each([
    ["MissingClaims", undefined, /claims must/],
    ["NullClaims", null, /claims must/],
    ["MissingEmail", {}, /email claim/],
    ["NonStringEmail", { email: 4 }, /email claim/],
    ["BlankEmail", { email: "  " }, /email claim/],
  ])("%s_ThrowsTypeErrorNamingTheParameter", (_scenario, claims, message) => {
    // Arrange / Act / Assert
    expect(() => extractAccessIdentity(claims)).toThrow(TypeError);
    expect(() => extractAccessIdentity(claims)).toThrow(message);
  });
});

describe("ACCESS_PROVIDER_NAME", () => {
  it("ProvisionedAccessLogin_IsFoundByLookupUsingTheSharedConstant", async () => {
    // Arrange
    await registerApplication({ db, name: "Billing", audience: "b-aud", roles: ["User"] });
    const { providerName, providerIdentifier } = extractAccessIdentity({
      email: "ada@example.com",
    });
    const { userId } = await provisionUser({
      db,
      email: providerIdentifier,
      applicationName: "Billing",
      roleName: "User",
    });

    // Act
    const found = await db
      .prepare("SELECT user_id FROM logins WHERE provider_name = ? AND provider_identifier = ?")
      .bind(providerName, providerIdentifier)
      .first();

    // Assert
    expect(found).toEqual({ user_id: userId });
  });
});
