import { describe, expect, it } from "vitest";
import { readAccessSettings } from "../../src/access/access-settings.js";

const env = {
  ACCESS_POLICY_ID: "pol",
  CLOUDFLARE_ACCOUNT_ID: "acct",
  CLOUDFLARE_API_TOKEN: "token",
};

describe("readAccessSettings", () => {
  it("MissingEnv_ThrowsTypeError", () => {
    // Act / Assert
    expect(() => readAccessSettings()).toThrow(TypeError);
  });

  it("NoPolicyId_ReturnsNull", () => {
    // Act / Assert
    expect(readAccessSettings({ ...env, ACCESS_POLICY_ID: "" })).toBeNull();
  });

  it("AllSet_ReturnsTheSettings", () => {
    // Act / Assert
    expect(readAccessSettings(env)).toEqual({
      policyId: "pol",
      accountId: "acct",
      apiToken: "token",
    });
  });

  it.each(["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"])(
    "PolicyIdWithout_%s_Throws",
    (variable) => {
      // Act / Assert
      expect(() => readAccessSettings({ ...env, [variable]: undefined })).toThrow(variable);
    },
  );
});
