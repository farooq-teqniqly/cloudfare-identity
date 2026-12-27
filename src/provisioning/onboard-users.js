import { runProvisioning } from "./run-provisioning.js";

/**
 * Provisions the input and then allows each successfully provisioned user through Access.
 * Users provisioned by an earlier run are included, so rerunning repairs a failed update.
 *
 * @param {object} options - The arguments of `runProvisioning`, plus `allow`.
 * @param {(emails: string[]) => Promise<string[]>} [options.allow] - Allows the addresses and
 *   resolves to those newly added. When absent, only the database is provisioned.
 * @returns {Promise<import("./run-provisioning.js").ProvisioningSummary &
 *   { emailsAllowed: string[] }>} The provisioning summary. A failed update is reported as the
 *   `accessPolicy` failure.
 * @throws {TypeError} If `allow` is not a function, or as `runProvisioning` does.
 */
export async function onboardUsers(options) {
  const { allow, ...provisioning } = options ?? {};
  if (allow !== undefined && typeof allow !== "function") {
    throw new TypeError("allow must be a function.");
  }

  const summary = { ...(await runProvisioning(provisioning)), emailsAllowed: [] };
  const failed = new Set(summary.failures.map(({ entry }) => entry));
  const emails = (provisioning.input.users ?? [])
    .filter((_, index) => !failed.has(`users[${index}]`))
    .map(({ email }) => email);

  if (allow !== undefined && emails.length > 0) {
    try {
      summary.emailsAllowed = await allow(emails);
    } catch (error) {
      summary.failures.push({ entry: "accessPolicy", message: error.message });
      try {
        provisioning.logger.warn("access policy update failed", { message: error.message });
      } catch {
        // A broken log sink must not lose the summary; the failure is already recorded.
      }
    }
  }

  return summary;
}
