import { describe, expect, it } from "vitest";
import {
  APPLICATION_HEADER,
  CREDENTIAL_HEADER,
  CREDENTIAL_SECRETS,
  checkCredential,
} from "../../src/identity/credential-gate.js";

const SECRETS = { "App.A": "A_INTERNAL_KEY", "App.B": "B_INTERNAL_KEY" };
const ENV = { A_INTERNAL_KEY: "key-a", B_INTERNAL_KEY: "key-b" };

function requestWith(headers) {
  return new Request("https://identity.example/v1/identity", { headers });
}

async function expectJson404(result) {
  expect(result.ok).toBe(false);
  expect(result.response.status).toBe(404);
  expect(result.response.headers.get("Content-Type")).toContain("application/json");
  expect(await result.response.json()).toEqual({ error: "Not found." });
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

  it("DifferentlyCasedApplication_ReturnsRegisteredApplicationName", async () => {
    // Arrange
    const request = requestWith({ [APPLICATION_HEADER]: "app.a", [CREDENTIAL_HEADER]: "key-a" });

    // Act
    const result = await checkCredential(request, ENV, SECRETS);

    // Assert
    expect(result).toEqual({ ok: true, application: "App.A" });
  });

  it("DifferentlyCasedApplicationWithOtherCredential_ReturnsJson404", async () => {
    // Arrange
    const request = requestWith({ [APPLICATION_HEADER]: "APP.A", [CREDENTIAL_HEADER]: "key-b" });

    // Act
    const result = await checkCredential(request, ENV, SECRETS);

    // Assert
    await expectJson404(result);
  });

  it("DefaultMapping_AcceptsTrainfreeAdminWithAdminInternalKey", async () => {
    // Arrange
    const request = requestWith({
      [APPLICATION_HEADER]: "Trainfree.Admin",
      [CREDENTIAL_HEADER]: "admin-secret",
    });

    // Act
    const result = await checkCredential(request, { ADMIN_INTERNAL_KEY: "admin-secret" });

    // Assert
    expect(result).toEqual({ ok: true, application: "Trainfree.Admin" });
  });

  it("DefaultMapping_MapsTrainfreeAdminToAdminInternalKey", () => {
    // Act / Assert
    expect(CREDENTIAL_SECRETS).toEqual({ "Trainfree.Admin": "ADMIN_INTERNAL_KEY" });
  });

  it.each([
    [
      "OtherApplicationsCredential",
      { [APPLICATION_HEADER]: "App.A", [CREDENTIAL_HEADER]: "key-b" },
    ],
    ["WrongCredential", { [APPLICATION_HEADER]: "App.A", [CREDENTIAL_HEADER]: "nope" }],
    ["MissingCredential", { [APPLICATION_HEADER]: "App.A" }],
    ["EmptyCredential", { [APPLICATION_HEADER]: "App.A", [CREDENTIAL_HEADER]: "" }],
    ["UnknownApplication", { [APPLICATION_HEADER]: "App.Z", [CREDENTIAL_HEADER]: "key-a" }],
    ["MissingApplication", { [CREDENTIAL_HEADER]: "key-a" }],
    ["PrototypeKeyApplication", { [APPLICATION_HEADER]: "toString", [CREDENTIAL_HEADER]: "x" }],
  ])("%s_ReturnsJson404", async (_name, headers) => {
    // Arrange
    const request = requestWith(headers);

    // Act
    const result = await checkCredential(request, ENV, SECRETS);

    // Assert
    await expectJson404(result);
  });

  it.each([
    ["SecretNotConfigured_NonEmptyCredential", {}, "anything"],
    ["SecretEmpty_NonEmptyCredential", { A_INTERNAL_KEY: "" }, "anything"],
    ["SecretNotString_NonEmptyCredential", { A_INTERNAL_KEY: 5 }, "5"],
    ["SecretNotConfigured_EmptyCredential", {}, ""],
    ["SecretEmpty_EmptyCredential", { A_INTERNAL_KEY: "" }, ""],
  ])("%s_ReturnsJson404", async (_name, env, credential) => {
    // Arrange
    const request = requestWith({
      [APPLICATION_HEADER]: "App.A",
      [CREDENTIAL_HEADER]: credential,
    });

    // Act
    const result = await checkCredential(request, env, SECRETS);

    // Assert
    await expectJson404(result);
  });

  it.each([
    ["MissingRequest", [undefined, ENV, SECRETS], /request must/],
    ["NonRequestObject", [{ headers: new Headers() }, ENV, SECRETS], /request must/],
    ["MissingEnv", [requestWith({}), null, SECRETS], /env must/],
    ["NonObjectEnv", [requestWith({}), "env", SECRETS], /env must/],
    ["NullSecretNames", [requestWith({}), ENV, null], /credentialSecrets must be an object/],
    ["NonObjectSecretNames", [requestWith({}), ENV, "map"], /credentialSecrets must be an object/],
    [
      "NonStringSecretName",
      [requestWith({}), ENV, { "App.A": 5 }],
      /credentialSecrets\["App.A"\] must be a non-empty string/,
    ],
    [
      "EmptySecretName",
      [requestWith({}), ENV, { "App.A": "" }],
      /credentialSecrets\["App.A"\] must be a non-empty string/,
    ],
    [
      "SharedSecretName",
      [requestWith({}), ENV, { "App.A": "SHARED", "App.B": "SHARED" }],
      /credentialSecrets must not map multiple applications to one secret/,
    ],
  ])("%s_RejectsWithTypeError", async (_name, args, message) => {
    // Act / Assert
    await expect(checkCredential(...args)).rejects.toThrow(TypeError);
    await expect(checkCredential(...args)).rejects.toThrow(message);
  });
});
