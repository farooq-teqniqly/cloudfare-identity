/**
 * Reads the settings for updating the Access policy during provisioning.
 *
 * @param {Record<string, string | undefined>} env - The process environment.
 * @returns {{ policyId: string, accountId: string, apiToken: string } | null} The settings,
 *   or `null` when `ACCESS_POLICY_ID` is unset and the policy is managed by hand.
 * @throws {TypeError} If `env` is not an object, or `ACCESS_POLICY_ID` is set without
 *   `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`.
 */
export function readAccessSettings(env) {
  if (typeof env !== "object" || env === null) {
    throw new TypeError("env must be an object.");
  }
  if (!env.ACCESS_POLICY_ID) {
    return null;
  }
  for (const variable of ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"]) {
    if (!env[variable]) {
      throw new TypeError(`${variable} must be set when ACCESS_POLICY_ID is.`);
    }
  }
  return {
    policyId: env.ACCESS_POLICY_ID,
    accountId: env.CLOUDFLARE_ACCOUNT_ID,
    apiToken: env.CLOUDFLARE_API_TOKEN,
  };
}
