import { readFile } from "node:fs/promises";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getPlatformProxy } from "wrangler";

const MIGRATION_PATH = new URL("../../migrations/0001_identity_schema.sql", import.meta.url);
const TABLES = ["access", "logins", "roles", "users", "applications"];

const platform = await getPlatformProxy({ persist: false });
const { DB: db } = platform.env;
const migrationStatements = (await readFile(MIGRATION_PATH, "utf8"))
  .split(/\n\s*\n/)
  .map((statement) => statement.trim())
  .filter((statement) => statement.length > 0);

const run = (sql, ...values) =>
  db
    .prepare(sql)
    .bind(...values)
    .run();
const count = async (table) =>
  (await db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).first()).total;

const addApplication = (id) =>
  run("INSERT INTO applications (id, name, audience) VALUES (?, ?, ?)", id, id, `aud-${id}`);
const addRole = (id, applicationId, name) =>
  run("INSERT INTO roles (id, application_id, name) VALUES (?, ?, ?)", id, applicationId, name);
const addUser = (id) => run("INSERT INTO users (id) VALUES (?)", id);
const addLogin = (userId, provider, identifier) =>
  run(
    "INSERT INTO logins (user_id, provider_name, provider_identifier) VALUES (?, ?, ?)",
    userId,
    provider,
    identifier,
  );
const addAccess = (userId, applicationId, roleId) =>
  run(
    "INSERT INTO access (user_id, application_id, role_id) VALUES (?, ?, ?)",
    userId,
    applicationId,
    roleId,
  );

beforeEach(async () => {
  await db.batch(TABLES.map((table) => db.prepare(`DROP TABLE IF EXISTS ${table}`)));
  await db.batch(migrationStatements.map((statement) => db.prepare(statement)));
});

afterAll(async () => {
  await platform.dispose();
});

describe("identity schema", () => {
  it("UserWithTwoApplications_StoresOneLoginOneUserTwoAccessRecords", async () => {
    // Arrange
    await addApplication("APP-AAAAAA");
    await addApplication("APP-BBBBBB");
    await addRole("ROL-AAAAAA", "APP-AAAAAA", "Administrator");
    await addRole("ROL-BBBBBB", "APP-BBBBBB", "User");
    await addUser("USR-111111");
    await addLogin("USR-111111", "cloudflare-access", "a@example.com");

    // Act
    await addAccess("USR-111111", "APP-AAAAAA", "ROL-AAAAAA");
    await addAccess("USR-111111", "APP-BBBBBB", "ROL-BBBBBB");

    // Assert
    const { results } = await db
      .prepare("SELECT application_id, role_id FROM access ORDER BY application_id")
      .all();
    expect(await count("logins")).toBe(1);
    expect(await count("users")).toBe(1);
    expect(results).toEqual([
      { application_id: "APP-AAAAAA", role_id: "ROL-AAAAAA" },
      { application_id: "APP-BBBBBB", role_id: "ROL-BBBBBB" },
    ]);
  });

  it("SameRoleNameInTwoApplications_StoresTwoDistinctRoles", async () => {
    // Arrange
    await addApplication("APP-AAAAAA");
    await addApplication("APP-BBBBBB");

    // Act
    await addRole("ROL-AAAAAA", "APP-AAAAAA", "User");
    await addRole("ROL-BBBBBB", "APP-BBBBBB", "User");

    // Assert
    expect(await count("roles")).toBe(2);
  });

  it("DuplicateRoleNameInOneApplication_IsRefused", async () => {
    // Arrange
    await addApplication("APP-AAAAAA");
    await addRole("ROL-111111", "APP-AAAAAA", "User");

    // Act / Assert
    await expect(addRole("ROL-222222", "APP-AAAAAA", "User")).rejects.toThrow(/UNIQUE/);
  });

  it("RoleFromAnotherApplication_IsRefused", async () => {
    // Arrange
    await addApplication("APP-AAAAAA");
    await addApplication("APP-BBBBBB");
    await addRole("ROL-BBBBBB", "APP-BBBBBB", "User");
    await addUser("USR-111111");

    // Act / Assert
    await expect(addAccess("USR-111111", "APP-AAAAAA", "ROL-BBBBBB")).rejects.toThrow(
      /FOREIGN KEY/,
    );
    expect(await count("access")).toBe(0);
  });

  it("SecondLoginForUser_IsRefused", async () => {
    // Arrange
    await addUser("USR-111111");
    await addLogin("USR-111111", "cloudflare-access", "a@example.com");

    // Act / Assert
    await expect(addLogin("USR-111111", "cloudflare-access", "b@example.com")).rejects.toThrow(
      /UNIQUE/,
    );
  });

  it("RepeatedProviderAndIdentifier_IsRefused", async () => {
    // Arrange
    await addUser("USR-111111");
    await addUser("USR-222222");
    await addLogin("USR-111111", "cloudflare-access", "a@example.com");

    // Act / Assert
    await expect(addLogin("USR-222222", "cloudflare-access", "a@example.com")).rejects.toThrow(
      /UNIQUE/,
    );
  });

  it("SameIdentifierUnderAnotherProvider_IsAccepted", async () => {
    // Arrange
    await addUser("USR-111111");
    await addUser("USR-222222");
    await addLogin("USR-111111", "cloudflare-access", "a@example.com");

    // Act
    await addLogin("USR-222222", "other-provider", "a@example.com");

    // Assert
    expect(await count("logins")).toBe(2);
  });

  it("SecondAccessRecordForSameApplication_IsRefused", async () => {
    // Arrange
    await addApplication("APP-AAAAAA");
    await addRole("ROL-111111", "APP-AAAAAA", "User");
    await addRole("ROL-222222", "APP-AAAAAA", "Administrator");
    await addUser("USR-111111");
    await addAccess("USR-111111", "APP-AAAAAA", "ROL-111111");

    // Act / Assert
    await expect(addAccess("USR-111111", "APP-AAAAAA", "ROL-222222")).rejects.toThrow(/UNIQUE/);
  });

  it.each([
    ["applications", "UPDATE applications SET audience = 'changed'"],
    ["roles", "UPDATE roles SET name = 'changed' WHERE id = 'ROL-111111'"],
    ["users", "UPDATE users SET id = id"],
    ["logins", "UPDATE logins SET provider_identifier = 'changed'"],
    ["access", "UPDATE access SET role_id = 'ROL-222222'"],
  ])("%sRowUpdated_RefreshesUpdatedAt", async (table, update) => {
    // Arrange
    await addApplication("APP-AAAAAA");
    await addRole("ROL-111111", "APP-AAAAAA", "User");
    await addRole("ROL-222222", "APP-AAAAAA", "Administrator");
    await addUser("USR-111111");
    await addLogin("USR-111111", "cloudflare-access", "a@example.com");
    await addAccess("USR-111111", "APP-AAAAAA", "ROL-111111");
    await run(`UPDATE ${table} SET updated_at = '2000-01-01T00:00:00.000Z'`);

    // Act
    await run(update);

    // Assert
    const row = await db.prepare(`SELECT updated_at FROM ${table}`).first();
    expect(Date.parse(row.updated_at)).toBeGreaterThan(Date.now() - 60_000);
  });

  it("UpdateWhenUpdatedAtIsAhead_AdvancesUpdatedAtPastPreviousValue", async () => {
    // Arrange
    const future = "2999-01-01T00:00:00.000Z";
    await addUser("USR-111111");
    await run("UPDATE users SET updated_at = ?", future);

    // Act
    await run("UPDATE users SET id = id");

    // Assert
    const row = await db.prepare("SELECT updated_at FROM users").first();
    expect(row.updated_at).toBe("2999-01-01T00:00:00.001Z");
  });

  it.each(TABLES)("%sRowWithMalformedUpdatedAt_IsRefused", async (table) => {
    // Arrange
    await addApplication("APP-AAAAAA");
    await addRole("ROL-111111", "APP-AAAAAA", "User");
    await addUser("USR-111111");
    await addLogin("USR-111111", "cloudflare-access", "a@example.com");
    await addAccess("USR-111111", "APP-AAAAAA", "ROL-111111");

    // Act / Assert
    await expect(run(`UPDATE ${table} SET updated_at = 'not-a-timestamp'`)).rejects.toThrow(
      /CHECK/,
    );
  });

  it.each([
    ["ApplicationWithWrongPrefix", () => addApplication("USR-111111")],
    ["ApplicationWithShortSuffix", () => addApplication("APP-11111")],
    ["ApplicationWithLongSuffix", () => addApplication("APP-1111111")],
    ["ApplicationWithLowercaseSuffix", () => addApplication("APP-abcdef")],
    ["ApplicationWithExcludedLetter", () => addApplication("APP-11111I")],
    ["ApplicationWithExcludedLetterL", () => addApplication("APP-11111L")],
    ["ApplicationWithNulSuffix", () => addApplication("APP-111111\u0000x")],
    ["UserWithNulSuffix", () => addUser("USR-111111\u0000x")],
    [
      "RoleWithNulSuffix",
      async () => {
        await addApplication("APP-AAAAAA");
        await addRole("ROL-111111\u0000x", "APP-AAAAAA", "User");
      },
    ],
    ["UserWithWrongPrefix", () => addUser("APP-111111")],
    ["UserWithExcludedLetter", () => addUser("USR-11111U")],
    [
      "RoleWithWrongPrefix",
      async () => {
        await addApplication("APP-AAAAAA");
        await addRole("USR-111111", "APP-AAAAAA", "User");
      },
    ],
    [
      "RoleWithExcludedLetter",
      async () => {
        await addApplication("APP-AAAAAA");
        await addRole("ROL-11111O", "APP-AAAAAA", "User");
      },
    ],
  ])("%s_IsRefused", async (_scenario, insert) => {
    // Arrange / Act / Assert
    await expect(insert()).rejects.toThrow(/CHECK/);
  });

  it.each([
    [
      "ApplicationNameDifferingByCase",
      async () => {
        await addApplication("APP-AAAAAA");
        await run(
          "INSERT INTO applications (id, name, audience) VALUES (?, ?, ?)",
          "APP-BBBBBB",
          "app-aaaaaa",
          "other",
        );
      },
      /UNIQUE constraint failed: applications\.name/,
    ],
    [
      "ApplicationAudienceDifferingByCase",
      async () => {
        await addApplication("APP-AAAAAA");
        await run(
          "INSERT INTO applications (id, name, audience) VALUES (?, ?, ?)",
          "APP-BBBBBB",
          "other",
          "AUD-app-aaaaaa",
        );
      },
      /UNIQUE constraint failed: applications\.audience/,
    ],
    [
      "RoleNameDifferingByCase",
      async () => {
        await addApplication("APP-AAAAAA");
        await addRole("ROL-111111", "APP-AAAAAA", "Administrator");
        await addRole("ROL-222222", "APP-AAAAAA", "ADMINISTRATOR");
      },
      /UNIQUE constraint failed: roles\.application_id, roles\.name/,
    ],
    [
      "ProviderIdentifierDifferingByCase",
      async () => {
        await addUser("USR-111111");
        await addUser("USR-222222");
        await addLogin("USR-111111", "cloudflare-access", "a@example.com");
        await addLogin("USR-222222", "cloudflare-access", "A@Example.COM");
      },
      /UNIQUE constraint failed: logins\.provider_name, logins\.provider_identifier/,
    ],
    [
      "ProviderNameDifferingByCase",
      async () => {
        await addUser("USR-111111");
        await addUser("USR-222222");
        await addLogin("USR-111111", "cloudflare-access", "a@example.com");
        await addLogin("USR-222222", "Cloudflare-Access", "a@example.com");
      },
      /UNIQUE constraint failed: logins\.provider_name, logins\.provider_identifier/,
    ],
  ])("%s_IsRefused", async (_scenario, insert, constraint) => {
    // Arrange / Act / Assert
    await expect(insert()).rejects.toThrow(constraint);
  });

  it("MixedCaseValues_ArePreservedOnRead", async () => {
    // Arrange
    await run(
      "INSERT INTO applications (id, name, audience) VALUES (?, ?, ?)",
      "APP-AAAAAA",
      "Billing App",
      "Aud-ABC",
    );
    await addRole("ROL-111111", "APP-AAAAAA", "Administrator");
    await addUser("USR-111111");

    // Act
    await addLogin("USR-111111", "Cloudflare-Access", "A@Example.com");

    // Assert
    const application = await db.prepare("SELECT name, audience FROM applications").first();
    const role = await db.prepare("SELECT name FROM roles").first();
    const login = await db.prepare("SELECT provider_name, provider_identifier FROM logins").first();
    expect(application).toEqual({ name: "Billing App", audience: "Aud-ABC" });
    expect(role).toEqual({ name: "Administrator" });
    expect(login).toEqual({
      provider_name: "Cloudflare-Access",
      provider_identifier: "A@Example.com",
    });
  });

  it.each([
    [
      "DuplicateApplicationName",
      async () => {
        await addApplication("APP-AAAAAA");
        await run(
          "INSERT INTO applications (id, name, audience) VALUES (?, ?, ?)",
          "APP-BBBBBB",
          "APP-AAAAAA",
          "other",
        );
      },
      /UNIQUE/,
    ],
    [
      "DuplicateApplicationAudience",
      async () => {
        await addApplication("APP-AAAAAA");
        await run(
          "INSERT INTO applications (id, name, audience) VALUES (?, ?, ?)",
          "APP-BBBBBB",
          "other",
          "aud-APP-AAAAAA",
        );
      },
      /UNIQUE/,
    ],
    [
      "BlankApplicationAudience",
      () =>
        run(
          "INSERT INTO applications (id, name, audience) VALUES (?, ?, ?)",
          "APP-AAAAAA",
          "name",
          "  ",
        ),
      /CHECK/,
    ],
    [
      "BlankApplicationName",
      () =>
        run(
          "INSERT INTO applications (id, name, audience) VALUES (?, ?, ?)",
          "APP-AAAAAA",
          "",
          "aud",
        ),
      /CHECK/,
    ],
    [
      "TabOnlyApplicationAudience",
      () =>
        run(
          "INSERT INTO applications (id, name, audience) VALUES (?, ?, ?)",
          "APP-AAAAAA",
          "name",
          "\t\n",
        ),
      /CHECK/,
    ],
    [
      "TabOnlyRoleName",
      async () => {
        await addApplication("APP-AAAAAA");
        await addRole("ROL-111111", "APP-AAAAAA", "\t");
      },
      /CHECK/,
    ],
    [
      "TabOnlyProviderIdentifier",
      async () => {
        await addUser("USR-111111");
        await addLogin("USR-111111", "cloudflare-access", "\t");
      },
      /CHECK/,
    ],
    [
      "BlankRoleName",
      async () => {
        await addApplication("APP-AAAAAA");
        await addRole("ROL-111111", "APP-AAAAAA", " ");
      },
      /CHECK/,
    ],
    [
      "BlankProviderName",
      async () => {
        await addUser("USR-111111");
        await addLogin("USR-111111", "", "a@example.com");
      },
      /CHECK/,
    ],
    [
      "BlankProviderIdentifier",
      async () => {
        await addUser("USR-111111");
        await addLogin("USR-111111", "cloudflare-access", "");
      },
      /CHECK/,
    ],
    ["RoleForMissingApplication", () => addRole("ROL-111111", "APP-AAAAAA", "User"), /FOREIGN KEY/],
    [
      "LoginForMissingUser",
      () => addLogin("USR-111111", "cloudflare-access", "a@example.com"),
      /FOREIGN KEY/,
    ],
    [
      "AccessForMissingUser",
      async () => {
        await addApplication("APP-AAAAAA");
        await addRole("ROL-111111", "APP-AAAAAA", "User");
        await addAccess("USR-111111", "APP-AAAAAA", "ROL-111111");
      },
      /FOREIGN KEY/,
    ],
    [
      "AccessForMissingApplication",
      async () => {
        await addUser("USR-111111");
        await addAccess("USR-111111", "APP-AAAAAA", "ROL-111111");
      },
      /FOREIGN KEY/,
    ],
    [
      "ApplicationWithoutAudience",
      () => run("INSERT INTO applications (id, name) VALUES (?, ?)", "APP-AAAAAA", "name"),
      /NOT NULL/,
    ],
  ])("%s_IsRefused", async (_scenario, insert, reason) => {
    // Arrange / Act / Assert
    await expect(insert()).rejects.toThrow(reason);
  });
});
