import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { onboardUsers } from "../../src/provisioning/onboard-users.js";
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

const input = () => ({
  applications: [{ name: "Billing", audience: "b-aud", roles: ["User"] }],
  users: [
    { email: "ada@example.com", applicationName: "Billing", roleName: "User" },
    { email: "bob@example.com", applicationName: "Billing", roleName: "Nope" },
  ],
});

const newLogger = () => ({ warn: vi.fn() });

describe("onboardUsers", () => {
  it("InvalidAllow_ThrowsBeforeWritingAnything", async () => {
    // Act / Assert
    await expect(
      onboardUsers({ db, input: input(), logger: newLogger(), allow: "nope" }),
    ).rejects.toThrow("allow");
    const { results } = await db.prepare("SELECT COUNT(*) AS total FROM users").all();
    expect(results[0].total).toBe(0);
  });

  it("MixedResults_AllowsOnlyTheProvisionedEmails", async () => {
    // Arrange
    const allow = vi.fn(async (emails) => emails);

    // Act
    const summary = await onboardUsers({ db, input: input(), logger: newLogger(), allow });

    // Assert
    expect(allow).toHaveBeenCalledWith(["ada@example.com"]);
    expect(summary.emailsAllowed).toEqual(["ada@example.com"]);
    expect(summary.failures.map(({ entry }) => entry)).toEqual(["users[1]"]);
  });

  it("AllowFails_ReportsAFailureAndWarns", async () => {
    // Arrange
    const logger = newLogger();
    const allow = async () => {
      throw new Error("HTTP 403");
    };

    // Act
    const summary = await onboardUsers({ db, input: input(), logger, allow });

    // Assert
    expect(summary.failures).toContainEqual({ entry: "accessPolicy", message: "HTTP 403" });
    expect(summary.usersCreated).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith("access policy update failed", {
      message: "HTTP 403",
    });
  });

  it("AllowAndLoggerFail_StillReportsTheFailure", async () => {
    // Arrange
    const logger = {
      warn: () => {
        throw new Error("log sink down");
      },
    };
    const allow = async () => {
      throw new Error("HTTP 403");
    };

    // Act
    const summary = await onboardUsers({ db, input: input(), logger, allow });

    // Assert
    expect(summary.failures).toContainEqual({ entry: "accessPolicy", message: "HTTP 403" });
  });

  it("NoAllow_OnlyProvisions", async () => {
    // Act
    const summary = await onboardUsers({ db, input: input(), logger: newLogger() });

    // Assert
    expect(summary.usersCreated).toBe(1);
    expect(summary.emailsAllowed).toEqual([]);
  });
});
