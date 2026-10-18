import { describe, expect, it } from "vitest";
import {
  APPLICATION_HEADER,
  CREDENTIAL_HEADER,
  checkCredential,
} from "../../src/identity/credential-gate.js";

const SECRETS = { "App.A": "A_INTERNAL_KEY", "App.B": "B_INTERNAL_KEY" };
const ENV = { A_INTERNAL_KEY: "key-a", B_INTERNAL_KEY: "key-b" };

function requestWith(headers) {
  return new Request("https://identity.example/v1/identity", { headers });
}

describe("checkCredential", () => {
  it("CorrectCredentialForNamedApplication_ReturnsApplicationName", async () => {
    // Arrange
    const request = requestWith({ [APPLICATION_HEADER]: "App.A", [CREDENTIAL_HEADER]: "key-a" });

    // Act
    const result = await checkCredential(request, ENV, SECRETS);

    // Assert
    expect(result).toEqual({ ok: true, application: "App.A" });
  });

  it.each([
    ["OtherApplicationsCredential", { "App.A": "key-b" }],
    ["WrongCredential", { "App.A": "nope" }],
    ["MissingCredential", {}],
    ["EmptyCredential", { "App.A": "" }],
  ])("%s_ReturnsJson404", async (_name, presented) => {
    // Arrange
    const headers = { [APPLICATION_HEADER]: "App.A" };
    if ("App.A" in presented) {
      headers[CREDENTIAL_HEADER] = presented["App.A"];
    }

    // Act
    const result = await checkCredential(requestWith(headers), ENV, SECRETS);

    // Assert
    expect(result.ok).toBe(false);
    expect(result.response.status).toBe(404);
    expect(result.response.headers.get("Content-Type")).toContain("application/json");
    expect(await result.response.json()).toEqual({ error: "Not found." });
  });

  it.each([
    ["UnknownApplication", { [APPLICATION_HEADER]: "App.Z", [CREDENTIAL_HEADER]: "key-a" }],
    ["MissingApplication", { [CREDENTIAL_HEADER]: "key-a" }],
    ["PrototypeKeyApplication", { [APPLICATION_HEADER]: "toString", [CREDENTIAL_HEADER]: "x" }],
  ])("%s_ReturnsJson404", async (_name, headers) => {
    // Arrange
    const request = requestWith(headers);

    // Act
    const result = await checkCredential(request, ENV, SECRETS);

    // Assert
    expect(result.ok).toBe(false);
    expect(result.response.status).toBe(404);
    expect(await result.response.json()).toEqual({ error: "Not found." });
  });

  it.each([
    ["SecretNotConfigured", {}],
    ["SecretEmpty", { A_INTERNAL_KEY: "" }],
  ])("%s_ReturnsJson404EvenWhenCredentialMatchesEmpty", async (_name, env) => {
    // Arrange
    const request = requestWith({ [APPLICATION_HEADER]: "App.A", [CREDENTIAL_HEADER]: "" });

    // Act
    const result = await checkCredential(request, env, SECRETS);

    // Assert
    expect(result.ok).toBe(false);
    expect(result.response.status).toBe(404);
  });

  it.each([
    ["MissingRequest", [undefined, ENV, SECRETS], /request must/],
    ["MissingEnv", [requestWith({}), null, SECRETS], /env must/],
    ["MissingSecretNames", [requestWith({}), ENV, null], /credentialSecrets must/],
  ])("%s_RejectsWithTypeError", async (_name, args, message) => {
    // Act / Assert
    await expect(checkCredential(...args)).rejects.toThrow(message);
  });
});
