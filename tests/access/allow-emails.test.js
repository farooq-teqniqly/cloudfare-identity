import { describe, expect, it, vi } from "vitest";
import { allowEmails } from "../../src/access/allow-emails.js";

const policy = () => ({
  id: "pol",
  uid: "pol",
  created_at: "2026-01-01",
  updated_at: "2026-01-01",
  app_count: 1,
  reusable: true,
  name: "users",
  decision: "allow",
  session_duration: "24h",
  include: [{ email: { email: "Ada@example.com" } }],
  exclude: [],
  require: [],
});

const clientFor = (current) => ({
  getPolicy: vi.fn(async () => current),
  updatePolicy: vi.fn(async () => {}),
});

describe("allowEmails", () => {
  it.each([
    ["client", { client: {} }],
    ["policyId", { policyId: "" }],
    ["emails", { emails: "bob@example.com" }],
  ])("Invalid_%s_ThrowsTypeError", async (name, override) => {
    // Arrange
    const options = { client: clientFor(policy()), policyId: "pol", emails: [], ...override };

    // Act / Assert
    await expect(allowEmails(options)).rejects.toThrow(name);
  });

  it("NewEmail_AddsItAndKeepsTheRestOfThePolicy", async () => {
    // Arrange
    const client = clientFor(policy());

    // Act
    const added = await allowEmails({ client, policyId: "pol", emails: ["bob@example.com"] });

    // Assert
    expect(added).toEqual(["bob@example.com"]);
    expect(client.updatePolicy).toHaveBeenCalledWith("pol", {
      name: "users",
      decision: "allow",
      session_duration: "24h",
      include: [{ email: { email: "Ada@example.com" } }, { email: { email: "bob@example.com" } }],
      exclude: [],
      require: [],
    });
  });

  it("EmailsAlreadyAllowedInAnyCase_WritesNothing", async () => {
    // Arrange
    const client = clientFor(policy());

    // Act
    const added = await allowEmails({ client, policyId: "pol", emails: ["ada@EXAMPLE.com"] });

    // Assert
    expect(added).toEqual([]);
    expect(client.updatePolicy).not.toHaveBeenCalled();
  });

  it("RepeatedEmail_IsAddedOnce", async () => {
    // Arrange
    const client = clientFor(policy());

    // Act
    const added = await allowEmails({
      client,
      policyId: "pol",
      emails: ["bob@example.com", "Bob@example.com"],
    });

    // Assert
    expect(added).toEqual(["bob@example.com"]);
  });

  it("PolicyThatDoesNotAllow_ThrowsAndWritesNothing", async () => {
    // Arrange
    const client = clientFor({ ...policy(), decision: "bypass" });

    // Act / Assert
    await expect(
      allowEmails({ client, policyId: "pol", emails: ["bob@example.com"] }),
    ).rejects.toThrow(RangeError);
    expect(client.updatePolicy).not.toHaveBeenCalled();
  });
});
