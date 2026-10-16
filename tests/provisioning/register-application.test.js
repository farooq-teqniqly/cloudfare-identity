import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ApplicationConflictError } from "../../src/provisioning/application-conflict-error.js";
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

const snapshot = async () => {
  const applications = await db.prepare("SELECT * FROM applications ORDER BY id").all();
  const roles = await db.prepare("SELECT * FROM roles ORDER BY id").all();
  return { applications: applications.results, roles: roles.results };
};

const sequentialIds = (offset = 0) => {
  const counters = {};
  return (prefix) => {
    counters[prefix] = (counters[prefix] ?? offset) + 1;
    return `${prefix}-${String(counters[prefix]).padStart(6, "0")}`;
  };
};

const billing = () => ({
  db,
  name: "Billing",
  audience: "billing-aud",
  roles: ["Administrator", "User"],
  newId: sequentialIds(),
});

const sparseRoles = () => {
  const roles = new Array(2);
  roles[1] = "User";
  return roles;
};

describe("registerApplication", () => {
  it("NewApplication_StoresApplicationAndRolesAndReportsCreated", async () => {
    // Arrange
    const options = billing();

    // Act
    const result = await registerApplication(options);

    // Assert
    const stored = await snapshot();
    expect(result).toEqual({
      applicationId: "APP-000001",
      created: true,
      addedRoles: ["Administrator", "User"],
    });
    expect(stored.applications).toMatchObject([
      { id: "APP-000001", name: "Billing", audience: "billing-aud" },
    ]);
    expect(stored.roles).toMatchObject([
      { id: "ROL-000001", application_id: "APP-000001", name: "Administrator" },
      { id: "ROL-000002", application_id: "APP-000001", name: "User" },
    ]);
  });

  it("DefaultIdGenerator_StoresSchemaConformingIds", async () => {
    // Arrange
    const options = { ...billing(), newId: undefined };

    // Act
    const result = await registerApplication(options);

    // Assert
    expect(result.applicationId).toMatch(/^APP-[0-9A-HJKMNP-TV-Z]{6}$/);
    expect((await snapshot()).roles).toHaveLength(2);
  });

  it("ApplicationWithNoRoles_StoresApplicationOnly", async () => {
    // Arrange
    const options = { ...billing(), roles: [] };

    // Act
    const result = await registerApplication(options);

    // Assert
    expect(result.addedRoles).toEqual([]);
    expect((await snapshot()).roles).toHaveLength(0);
  });

  it("RerunWithSameInput_ChangesNothing", async () => {
    // Arrange
    const first = await registerApplication(billing());
    const before = await snapshot();

    // Act
    const second = await registerApplication(billing());

    // Assert
    expect(second).toEqual({ applicationId: first.applicationId, created: false, addedRoles: [] });
    expect(await snapshot()).toEqual(before);
  });

  it.each([
    ["NameDifferingByCase", { name: "BILLING" }],
    ["AudienceDifferingByCase", { audience: "Billing-AUD" }],
    ["RoleNamesDifferingByCase", { roles: ["administrator", "USER"] }],
  ])("RerunWith%s_ChangesNothing", async (_scenario, override) => {
    // Arrange
    await registerApplication(billing());
    const before = await snapshot();

    // Act
    const result = await registerApplication({ ...billing(), ...override });

    // Assert
    expect(result).toMatchObject({ created: false, addedRoles: [] });
    expect(await snapshot()).toEqual(before);
  });

  it("RerunWithAdditionalRole_AddsOnlyTheMissingRole", async () => {
    // Arrange
    await registerApplication(billing());
    const before = await snapshot();

    // Act
    const result = await registerApplication({
      ...billing(),
      roles: ["User", "Auditor"],
      newId: sequentialIds(10),
    });

    // Assert
    const after = await snapshot();
    expect(result).toMatchObject({ created: false, addedRoles: ["Auditor"] });
    expect(after.applications).toEqual(before.applications);
    expect(after.roles.filter((role) => role.name !== "Auditor")).toEqual(before.roles);
    expect(after.roles).toHaveLength(3);
  });

  it("SecondApplication_LeavesTheFirstUnchanged", async () => {
    // Arrange
    await registerApplication(billing());
    const before = await snapshot();

    // Act
    const result = await registerApplication({
      db,
      name: "Taskflow",
      audience: "taskflow-aud",
      roles: ["Administrator", "User"],
      newId: sequentialIds(10),
    });

    // Assert
    const after = await snapshot();
    expect(result).toMatchObject({ created: true });
    expect(after.applications).toHaveLength(2);
    expect(after.applications.filter((row) => row.id === "APP-000001")).toEqual(
      before.applications,
    );
    expect(after.roles.filter((row) => row.application_id === "APP-000001")).toEqual(before.roles);
    expect(after.roles.filter((row) => row.application_id === "APP-000011")).toHaveLength(2);
  });

  it.each([
    ["NameWithDifferentAudience", { audience: "other-aud" }],
    ["AudienceUnderDifferentName", { name: "Other" }],
  ])("%s_ThrowsConflictAndChangesNothing", async (_scenario, override) => {
    // Arrange
    await registerApplication(billing());
    const before = await snapshot();

    // Act / Assert
    await expect(
      registerApplication({ ...billing(), ...override, roles: ["Extra"] }),
    ).rejects.toThrow(ApplicationConflictError);
    expect(await snapshot()).toEqual(before);
  });

  it("FailureWhileWritingRoles_LeavesNoApplicationAndRetrySucceeds", async () => {
    // Arrange
    const failing = {
      ...billing(),
      newId: (prefix) => (prefix === "APP" ? "APP-AAAAAA" : "ROL-AAAAAA"),
    };

    // Act / Assert
    await expect(registerApplication(failing)).rejects.toThrow();
    expect((await snapshot()).applications).toHaveLength(0);
    await expect(registerApplication(billing())).resolves.toMatchObject({ created: true });
  });

  it("ConcurrentRegistrationWinsRace_ReusesWinnerAndAddsMissingRoles", async () => {
    // Arrange
    let hasRaced = false;
    const racingDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        if (!hasRaced) {
          hasRaced = true;
          await registerApplication({
            ...billing(),
            roles: ["Administrator"],
            newId: sequentialIds(10),
          });
        }
        return db.batch(statements);
      },
    };

    // Act
    const result = await registerApplication({ ...billing(), db: racingDb });

    // Assert
    expect(result).toEqual({ applicationId: "APP-000011", created: false, addedRoles: ["User"] });
    expect((await snapshot()).applications).toHaveLength(1);
  });

  it("GeneratedIdCollidesWithExistingRow_RetriesWithFreshIdsAndLogsFirstFailure", async () => {
    // Arrange
    await registerApplication(billing());
    const warnings = [];
    const logger = { warn: (message, fields) => warnings.push({ message, fields }) };
    let attempts = 0;
    const newId = (prefix) => {
      attempts += 1;
      return attempts <= 2 ? `${prefix}-000001` : `${prefix}-0000${attempts + 10}`;
    };

    // Act
    const result = await registerApplication({
      db,
      name: "Payroll",
      audience: "payroll-aud",
      roles: ["Clerk"],
      newId,
      logger,
    });

    // Assert
    expect(result).toMatchObject({ created: true, addedRoles: ["Clerk"] });
    expect(warnings).toHaveLength(1);
    expect(warnings[0].fields.error).toBeInstanceOf(Error);
  });

  it("LoggerThatThrows_StillRetriesAndRegisters", async () => {
    // Arrange
    await registerApplication(billing());
    const logger = {
      warn: () => {
        throw new Error("logger down");
      },
    };
    let attempts = 0;
    const newId = (prefix) => {
      attempts += 1;
      return attempts <= 2 ? `${prefix}-000001` : `${prefix}-0000${attempts + 10}`;
    };

    // Act
    const result = await registerApplication({
      db,
      name: "Payroll",
      audience: "payroll-aud",
      roles: ["Clerk"],
      newId,
      logger,
    });

    // Assert
    expect(result).toMatchObject({ created: true, addedRoles: ["Clerk"] });
  });

  it("RolesDifferingOnlyByNonAsciiCase_AreTreatedAsDistinct", async () => {
    // Arrange
    const options = { ...billing(), roles: ["Éa", "éa"] };

    // Act
    const result = await registerApplication(options);

    // Assert
    expect(result.addedRoles).toEqual(["Éa", "éa"]);
  });

  it.each([
    ["MissingDb", { db: undefined }, /db must/],
    ["DbWithoutBatch", { db: { prepare: () => {} } }, /db must/],
    ["DbWithoutPrepare", { db: { batch: () => {} } }, /db must/],
    ["MissingName", { name: undefined }, /name must/],
    ["NonStringName", { name: 5 }, /name must/],
    ["BlankName", { name: "  " }, /name must/],
    ["MissingAudience", { audience: undefined }, /audience must/],
    ["NonStringAudience", { audience: {} }, /audience must/],
    ["BlankAudience", { audience: "	" }, /audience must/],
    ["MissingRoles", { roles: undefined }, /roles must/],
    ["NonArrayRoles", { roles: "User" }, /roles must/],
    ["NonStringRole", { roles: ["User", 3] }, /role name/],
    ["BlankRole", { roles: ["User", " "] }, /role name/],
    ["SparseRoles", { roles: sparseRoles() }, /role name/],
    ["NonFunctionNewId", { newId: "nope" }, /newId must/],
    ["LoggerWithoutWarn", { logger: {} }, /logger must/],
  ])("%s_ThrowsTypeErrorNamingTheParameter", async (_scenario, overrides, message) => {
    // Arrange
    const options = { ...billing(), ...overrides };

    // Act / Assert
    await expect(registerApplication(options)).rejects.toThrow(TypeError);
    await expect(registerApplication(options)).rejects.toThrow(message);
  });

  it("SparseRoles_LeavesDatabaseUnchanged", async () => {
    // Arrange
    const before = await snapshot();

    // Act
    await registerApplication({ ...billing(), roles: sparseRoles() }).catch(() => {});

    // Assert
    expect(await snapshot()).toEqual(before);
  });

  it("MissingOptions_ThrowsTypeErrorNamingOptions", async () => {
    // Arrange / Act / Assert
    await expect(registerApplication(undefined)).rejects.toThrow(/options/);
  });

  it("RolesDuplicatedIgnoringCase_ThrowsRangeError", async () => {
    // Arrange
    const options = { ...billing(), roles: ["User", "user"] };

    // Act / Assert
    await expect(registerApplication(options)).rejects.toThrow(RangeError);
  });
});
