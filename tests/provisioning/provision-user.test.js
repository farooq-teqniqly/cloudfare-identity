import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCESS_PROVIDER_NAME } from "../../src/identity/provider.js";
import { AccessConflictError } from "../../src/provisioning/access-conflict-error.js";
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
  await registerApplication({
    db,
    name: "Billing",
    audience: "b-aud",
    roles: ["Administrator", "User"],
  });
  await registerApplication({
    db,
    name: "Taskflow",
    audience: "t-aud",
    roles: ["Administrator", "User"],
  });
});

afterAll(async () => {
  await database.dispose();
});

const snapshot = async () => {
  const tables = ["users", "logins", "access"];
  const entries = await Promise.all(
    tables.map(async (table) => [
      table,
      (await db.prepare(`SELECT * FROM ${table}`).all()).results,
    ]),
  );
  return Object.fromEntries(entries);
};

const ada = (overrides = {}) => ({
  db,
  email: "ada@example.com",
  applicationName: "Billing",
  roleName: "Administrator",
  ...overrides,
});

describe("provisionUser", () => {
  it("NewLogin_StoresUserLoginAndAccess", async () => {
    // Arrange
    const options = ada({ newId: () => "USR-000001" });

    // Act
    const result = await provisionUser(options);

    // Assert
    const stored = await snapshot();
    expect(result).toEqual({ userId: "USR-000001", created: true, accessGranted: true });
    expect(stored.users).toMatchObject([{ id: "USR-000001" }]);
    expect(stored.logins).toMatchObject([
      {
        user_id: "USR-000001",
        provider_name: ACCESS_PROVIDER_NAME,
        provider_identifier: "ada@example.com",
      },
    ]);
    expect(stored.access).toHaveLength(1);
  });

  it("DefaultIdGenerator_StoresSchemaConformingUserId", async () => {
    // Arrange
    const options = ada();

    // Act
    const result = await provisionUser(options);

    // Assert
    expect(result.userId).toMatch(/^USR-[0-9A-HJKMNP-TV-Z]{6}$/);
  });

  it("RerunWithSameInput_ChangesNothing", async () => {
    // Arrange
    const first = await provisionUser(ada());
    const before = await snapshot();

    // Act
    const second = await provisionUser(ada());

    // Assert
    expect(second).toEqual({ userId: first.userId, created: false, accessGranted: false });
    expect(await snapshot()).toEqual(before);
  });

  it("RerunWithEmailDifferingByCase_ChangesNothing", async () => {
    // Arrange
    await provisionUser(ada());
    const before = await snapshot();

    // Act
    const result = await provisionUser(ada({ email: "ADA@Example.com" }));

    // Assert
    expect(result).toMatchObject({ created: false, accessGranted: false });
    expect(await snapshot()).toEqual(before);
  });

  it("RerunWithApplicationAndRoleNamesDifferingByCase_ChangesNothing", async () => {
    // Arrange
    await provisionUser(ada());
    const before = await snapshot();

    // Act
    const result = await provisionUser(
      ada({ applicationName: "BILLING", roleName: "administrator" }),
    );

    // Assert
    expect(result).toMatchObject({ created: false, accessGranted: false });
    expect(await snapshot()).toEqual(before);
  });

  it("ExistingUserGrantedSecondApplication_AddsOnlyAccessWithItsOwnRole", async () => {
    // Arrange
    const first = await provisionUser(ada());
    const before = await snapshot();

    // Act
    const result = await provisionUser(ada({ applicationName: "Taskflow", roleName: "User" }));

    // Assert
    const after = await snapshot();
    expect(result).toEqual({ userId: first.userId, created: false, accessGranted: true });
    expect(after.users).toEqual(before.users);
    expect(after.logins).toEqual(before.logins);
    expect(after.access).toHaveLength(2);
  });

  it("ExistingAccessWithDifferentRole_ThrowsConflictAndChangesNothing", async () => {
    // Arrange
    await provisionUser(ada());
    const before = await snapshot();

    // Act / Assert
    await expect(provisionUser(ada({ roleName: "User" }))).rejects.toThrow(AccessConflictError);
    expect(await snapshot()).toEqual(before);
  });

  it("FailureAfterStartingNewLoginAndUser_LeavesNeitherAndRetrySucceeds", async () => {
    // Arrange
    const failingDb = {
      prepare: (sql) => db.prepare(sql),
      batch: (statements) =>
        db.batch([...statements, db.prepare("INSERT INTO users (id) VALUES ('invalid')")]),
    };

    // Act / Assert
    await expect(provisionUser(ada({ db: failingDb }))).rejects.toThrow();
    expect(await snapshot()).toEqual({ users: [], logins: [], access: [] });
    await expect(provisionUser(ada())).resolves.toMatchObject({ created: true });
  });

  it.each([
    [
      "SameLoginOtherApplication",
      { applicationName: "Taskflow", roleName: "User" },
      { created: false, accessGranted: true },
    ],
    ["SameLoginSameAccess", {}, { created: false, accessGranted: false }],
  ])("ConcurrentCallWinsRace_%s_ReusesWinnerAndReconciles", async (_scenario, loser, expected) => {
    // Arrange
    let hasRaced = false;
    const racingDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        if (!hasRaced) {
          hasRaced = true;
          await provisionUser(ada());
        }
        return db.batch(statements);
      },
    };

    // Act
    const result = await provisionUser(ada({ db: racingDb, ...loser }));

    // Assert
    const stored = await snapshot();
    expect(result).toMatchObject(expected);
    expect(stored.users).toHaveLength(1);
    expect(stored.logins).toHaveLength(1);
    expect(stored.access).toHaveLength(expected.accessGranted ? 2 : 1);
  });

  it("ConcurrentCallWinsRaceWithDifferentRole_ThrowsConflictAfterRetry", async () => {
    // Arrange
    let hasRaced = false;
    const racingDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        if (!hasRaced) {
          hasRaced = true;
          await provisionUser(ada());
        }
        return db.batch(statements);
      },
    };

    // Act / Assert
    await expect(provisionUser(ada({ db: racingDb, roleName: "User" }))).rejects.toThrow(
      AccessConflictError,
    );
    expect((await snapshot()).access).toHaveLength(1);
  });

  it("RoleRenamedAfterFailedWrite_RetryThrowsRangeErrorAndGrantsNothing", async () => {
    // Arrange
    let attempts = 0;
    const renamingDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        attempts += 1;
        if (attempts === 1) {
          await db.prepare("UPDATE roles SET name = 'Owner' WHERE name = 'Administrator'").run();
          throw new Error("transient");
        }
        return db.batch(statements);
      },
    };

    // Act / Assert
    await expect(provisionUser(ada({ db: renamingDb }))).rejects.toThrow(RangeError);
    expect((await snapshot()).access).toHaveLength(0);
  });

  it("FailedWrite_LogsWarningWithFailureAndRetriesOnce", async () => {
    // Arrange
    const warnings = [];
    const logger = { warn: (message, fields) => warnings.push({ message, fields }) };
    let attempts = 0;
    const flakyDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("transient");
        }
        return db.batch(statements);
      },
    };

    // Act
    const result = await provisionUser(ada({ db: flakyDb, logger }));

    // Assert
    expect(result).toMatchObject({ created: true, accessGranted: true });
    expect(warnings).toHaveLength(1);
    expect(warnings[0].fields.error.message).toBe("transient");
  });

  it("LoggerThatThrows_StillRetriesAndProvisions", async () => {
    // Arrange
    const logger = {
      warn: () => {
        throw new Error("logger down");
      },
    };
    let attempts = 0;
    const flakyDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("transient");
        }
        return db.batch(statements);
      },
    };

    // Act
    const result = await provisionUser(ada({ db: flakyDb, logger }));

    // Assert
    expect(result).toMatchObject({ created: true });
  });

  it("FailureOnBothAttempts_PropagatesSecondFailure", async () => {
    // Arrange
    let attempts = 0;
    const brokenDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async () => {
        attempts += 1;
        throw new Error(`failure ${attempts}`);
      },
    };

    // Act / Assert
    await expect(provisionUser(ada({ db: brokenDb }))).rejects.toThrow("failure 2");
  });

  it.each([
    ["NonObjectLogger", { logger: "nope" }],
    ["LoggerWithoutWarn", { logger: {} }],
  ])("%s_ThrowsTypeErrorNamingLogger", async (_scenario, overrides) => {
    // Arrange
    const options = ada(overrides);

    // Act / Assert
    await expect(provisionUser(options)).rejects.toThrow(/logger must/);
  });

  it.each([
    ["UnknownApplication", { applicationName: "Nope" }, /applicationName/],
    ["UnknownRole", { roleName: "Nope" }, /roleName/],
    ["RoleOfAnotherApplication", { roleName: "Auditor" }, /roleName/],
  ])("%s_ThrowsRangeErrorAndChangesNothing", async (_scenario, overrides, message) => {
    // Arrange
    await registerApplication({ db, name: "Payroll", audience: "p-aud", roles: ["Auditor"] });
    const before = await snapshot();

    // Act / Assert
    await expect(provisionUser(ada(overrides))).rejects.toThrow(RangeError);
    await expect(provisionUser(ada(overrides))).rejects.toThrow(message);
    expect(await snapshot()).toEqual(before);
  });

  it.each([
    ["MissingDb", { db: undefined }, /db must/],
    ["DbWithoutBatch", { db: { prepare: () => {} } }, /db must/],
    ["DbWithoutPrepare", { db: { batch: () => {} } }, /db must/],
    ["MissingEmail", { email: undefined }, /email must/],
    ["NonStringEmail", { email: 5 }, /email must/],
    ["BlankEmail", { email: " " }, /email must/],
    ["EmailWithLeadingWhitespace", { email: " ada@example.com" }, /email must/],
    ["EmailWithTrailingWhitespace", { email: "ada@example.com " }, /email must/],
    ["EmailWithoutAtSign", { email: "bob.example.com" }, /email must/],
    ["EmailWithoutDomainDot", { email: "bob@example" }, /email must/],
    ["EmailWithInnerSpace", { email: "bob smith@example.com" }, /email must/],
    ["EmailWithTwoAtSigns", { email: "bob@@example.com" }, /email must/],
    ["MissingApplicationName", { applicationName: undefined }, /applicationName must/],
    ["BlankApplicationName", { applicationName: " " }, /applicationName must/],
    ["MissingRoleName", { roleName: undefined }, /roleName must/],
    ["BlankRoleName", { roleName: " " }, /roleName must/],
    ["NonFunctionNewId", { newId: "nope" }, /newId must/],
  ])("%s_ThrowsTypeErrorNamingTheParameter", async (_scenario, overrides, message) => {
    // Arrange
    const options = ada(overrides);

    // Act / Assert
    await expect(provisionUser(options)).rejects.toThrow(TypeError);
    await expect(provisionUser(options)).rejects.toThrow(message);
  });

  it("MissingOptions_ThrowsTypeErrorNamingOptions", async () => {
    // Arrange / Act / Assert
    await expect(provisionUser(undefined)).rejects.toThrow(/options/);
  });
});
