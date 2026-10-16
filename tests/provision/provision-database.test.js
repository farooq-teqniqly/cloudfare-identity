import { describe, expect, it, vi } from "vitest";
import { provisionDatabase } from "../../src/provision/provision-database.js";

function createClient({ databases = [], createdId = "new-id" } = {}) {
  return {
    listDatabases: vi.fn(async () => databases),
    createDatabase: vi.fn(async (name) => ({ id: createdId, name })),
  };
}

describe("provisionDatabase", () => {
  it("NoExistingDatabase_CreatesAndReturnsNewId", async () => {
    // Arrange
    const client = createClient();

    // Act
    const result = await provisionDatabase({ client, name: "cloudfare-identity" });

    // Assert
    expect(result).toEqual({ id: "new-id", created: true });
    expect(client.createDatabase).toHaveBeenCalledWith("cloudfare-identity");
  });

  it("ExistingDatabase_ReturnsExistingIdWithoutCreating", async () => {
    // Arrange
    const client = createClient({
      databases: [
        { id: "other-id", name: "cloudfare-identity-staging" },
        { id: "existing-id", name: "cloudfare-identity" },
      ],
    });

    // Act
    const result = await provisionDatabase({ client, name: "cloudfare-identity" });

    // Assert
    expect(result).toEqual({ id: "existing-id", created: false });
    expect(client.createDatabase).not.toHaveBeenCalled();
  });

  it("OnlyNamesContainingTheTarget_CreatesDatabase", async () => {
    // Arrange
    const client = createClient({ databases: [{ id: "x", name: "cloudfare-identity-staging" }] });

    // Act
    const result = await provisionDatabase({ client, name: "cloudfare-identity" });

    // Assert
    expect(result.created).toBe(true);
  });

  it("ListFails_PropagatesErrorAndCreatesNothing", async () => {
    // Arrange
    const client = createClient();
    client.listDatabases.mockRejectedValue(new Error("unreachable"));

    // Act / Assert
    await expect(provisionDatabase({ client, name: "cloudfare-identity" })).rejects.toThrow(
      "unreachable",
    );
    expect(client.createDatabase).not.toHaveBeenCalled();
  });

  it("CreateFails_PropagatesError", async () => {
    // Arrange
    const client = createClient();
    client.createDatabase.mockRejectedValue(new Error("denied"));

    // Act / Assert
    await expect(provisionDatabase({ client, name: "cloudfare-identity" })).rejects.toThrow(
      "denied",
    );
  });

  it.each([
    ["MissingOptions", undefined],
    ["MissingClient", { name: "n" }],
    ["ClientWithoutMethods", { client: {}, name: "n" }],
    ["MissingName", { client: createClient() }],
    ["EmptyName", { client: createClient(), name: "" }],
  ])("%s_ThrowsTypeError", async (_scenario, options) => {
    // Arrange / Act / Assert
    await expect(provisionDatabase(options)).rejects.toThrow(TypeError);
  });
});
