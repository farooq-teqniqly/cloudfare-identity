import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runProvisioning } from "../../src/provisioning/run-provisioning.js";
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

const validInput = () => ({
  applications: [
    { name: "Billing", audience: "b-aud", roles: ["Administrator", "User"] },
    { name: "Taskflow", audience: "t-aud", roles: ["User"] },
  ],
  users: [
    { email: "ada@example.com", applicationName: "Billing", roleName: "Administrator" },
    { email: "ada@example.com", applicationName: "Taskflow", roleName: "User" },
    { email: "bob@example.com", applicationName: "Billing", roleName: "User" },
  ],
});

const counts = async () => {
  const tables = ["applications", "roles", "users", "logins", "access"];
  const entries = await Promise.all(
    tables.map(async (table) => {
      const { results } = await db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).all();
      return [table, results[0].total];
    }),
  );
  return Object.fromEntries(entries);
};

const newLogger = () => ({ warn: vi.fn() });

describe("runProvisioning", () => {
  it("ValidInput_ProvisionsEveryApplicationRoleAndUser", async () => {
    // Arrange
    const input = validInput();

    // Act
    const summary = await runProvisioning({ db, input, logger: newLogger() });

    // Assert
    expect(await counts()).toEqual({ applications: 2, roles: 3, users: 2, logins: 2, access: 3 });
    expect(summary).toEqual({
      applicationsCreated: 2,
      rolesAdded: 3,
      usersCreated: 2,
      accessGranted: 3,
      failures: [],
    });
  });

  it("SameInputRunTwice_ChangesNothingTheSecondTime", async () => {
    // Arrange
    await runProvisioning({ db, input: validInput(), logger: newLogger() });
    const before = await counts();

    // Act
    const summary = await runProvisioning({ db, input: validInput(), logger: newLogger() });

    // Assert
    expect(await counts()).toEqual(before);
    expect(summary).toEqual({
      applicationsCreated: 0,
      rolesAdded: 0,
      usersCreated: 0,
      accessGranted: 0,
      failures: [],
    });
  });

  it("InputWithOnlyUsers_ProvisionsAgainstExistingApplications", async () => {
    // Arrange
    const { applications, users } = validInput();
    await runProvisioning({ db, input: { applications }, logger: newLogger() });

    // Act
    const summary = await runProvisioning({ db, input: { users }, logger: newLogger() });

    // Assert
    expect(summary.usersCreated).toBe(2);
    expect(summary.failures).toEqual([]);
  });

  it.each([
    [
      "UnknownApplication",
      { email: "cy@example.com", applicationName: "Nope", roleName: "User" },
      "applicationName",
    ],
    [
      "UnknownRole",
      { email: "cy@example.com", applicationName: "Billing", roleName: "Owner" },
      "roleName",
    ],
    ["BlankEmail", { email: "  ", applicationName: "Billing", roleName: "User" }, "email"],
    ["NotAnObject", "cy@example.com", "users[3]"],
  ])("User_%s_IsReportedAndWritesNothingForThatEntry", async (_name, entry, expected) => {
    // Arrange
    const input = validInput();
    input.users.push(entry);
    const logger = newLogger();

    // Act
    const summary = await runProvisioning({ db, input, logger });

    // Assert
    expect(await counts()).toEqual({ applications: 2, roles: 3, users: 2, logins: 2, access: 3 });
    expect(summary.usersCreated).toBe(2);
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0].entry).toBe("users[3]");
    expect(summary.failures[0].message).toContain(expected);
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it("ConflictingAccess_IsReportedAndTheRestStillProvision", async () => {
    // Arrange
    const input = validInput();
    input.users.splice(1, 0, {
      email: "ada@example.com",
      applicationName: "Billing",
      roleName: "User",
    });

    // Act
    const summary = await runProvisioning({ db, input, logger: newLogger() });

    // Assert
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0].entry).toBe("users[1]");
    expect(summary.usersCreated).toBe(2);
    expect(summary.accessGranted).toBe(3);
  });

  it.each([
    ["MissingAudience", { name: "Broken", roles: ["User"] }, "audience"],
    ["RolesNotAnArray", { name: "Broken", audience: "x-aud", roles: "User" }, "roles"],
    ["NotAnObject", null, "applications[2]"],
  ])("Application_%s_IsReportedAndWritesNothingForThatEntry", async (_name, entry, expected) => {
    // Arrange
    const input = validInput();
    input.applications.push(entry);

    // Act
    const summary = await runProvisioning({ db, input, logger: newLogger() });

    // Assert
    expect((await counts()).applications).toBe(2);
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0].entry).toBe("applications[2]");
    expect(summary.failures[0].message).toContain(expected);
  });

  it("UsersOfAFailedApplication_AreReportedToo", async () => {
    // Arrange
    const input = {
      applications: [{ name: "Broken", roles: ["User"] }],
      users: [{ email: "ada@example.com", applicationName: "Broken", roleName: "User" }],
    };

    // Act
    const summary = await runProvisioning({ db, input, logger: newLogger() });

    // Assert
    expect(summary.failures.map((failure) => failure.entry)).toEqual([
      "applications[0]",
      "users[0]",
    ]);
    expect((await counts()).users).toBe(0);
  });

  it("LoggerWarnThrows_StillRecordsFailureAndRunsLaterEntries", async () => {
    // Arrange
    const logger = {
      warn: vi.fn(() => {
        throw new Error("log sink down");
      }),
    };
    const { applications } = validInput();
    const input = { applications: [null, ...applications] };

    // Act
    const summary = await runProvisioning({ db, input, logger });

    // Assert
    expect(summary.failures.map((failure) => failure.entry)).toEqual(["applications[0]"]);
    expect(summary.applicationsCreated).toBe(2);
  });

  it.each([
    ["MissingOptions", undefined],
    ["NullOptions", null],
    ["MissingDb", { input: {}, logger: newLogger() }],
    ["DbWithoutBatch", { db: { prepare() {} }, input: {}, logger: newLogger() }],
    ["MissingInput", { db: "unused", logger: newLogger() }],
    ["NullInput", { db: "unused", input: null, logger: newLogger() }],
    ["ArrayInput", { db: "unused", input: [], logger: newLogger() }],
    ["ApplicationsNotAnArray", { db: "unused", input: { applications: {} }, logger: newLogger() }],
    ["UsersNotAnArray", { db: "unused", input: { users: "ada" }, logger: newLogger() }],
    ["MissingLogger", { db: "unused", input: {} }],
    ["LoggerWithoutWarn", { db: "unused", input: {}, logger: {} }],
  ])("%s_ThrowsTypeError", async (_name, options) => {
    // Arrange
    const resolvedOptions = options?.db === "unused" ? { ...options, db } : options;

    // Act / Assert
    await expect(runProvisioning(resolvedOptions)).rejects.toThrow(TypeError);
  });
});
