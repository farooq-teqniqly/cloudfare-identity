// Fields the API reports but does not accept back.
const READ_ONLY_FIELDS = new Set([
  "id",
  "uid",
  "created_at",
  "updated_at",
  "app_count",
  "reusable",
  "account_id",
]);

/**
 * Adds email addresses to an Allow policy's Include rules, safely repeatable. The update
 * replaces the whole policy, so every other writable setting is sent back unchanged.
 *
 * @param {object} options - The request.
 * @param {{ getPolicy: Function, updatePolicy: Function }} options.client - The policy client.
 * @param {string} options.policyId - The reusable Access policy to edit.
 * @param {string[]} options.emails - The addresses to allow.
 * @param {AbortSignal} [options.signal] - Cancels the client's requests.
 * @returns {Promise<string[]>} The addresses this call added.
 * @throws {TypeError} If `client`, `policyId`, or `emails` is missing or of the wrong type.
 * @throws {RangeError} If the policy's action is not Allow.
 * @throws {Error} If the client's requests fail.
 */
export async function allowEmails(options) {
  const { client, policyId, emails, signal } = options ?? {};
  if (typeof client?.getPolicy !== "function" || typeof client.updatePolicy !== "function") {
    throw new TypeError("client must have getPolicy and updatePolicy functions.");
  }
  if (typeof policyId !== "string" || policyId === "") {
    throw new TypeError("policyId must be a non-empty string.");
  }
  if (!Array.isArray(emails) || emails.some((email) => typeof email !== "string")) {
    throw new TypeError("emails must be an array of strings.");
  }

  const policy = await client.getPolicy(policyId, { signal });
  // Adding an address to a bypass or block policy would do something other than invite.
  if (policy.decision !== "allow") {
    throw new RangeError(`policyId "${policyId}" is not an Allow policy.`);
  }

  const include = policy.include ?? [];
  const known = new Set(include.flatMap((rule) => rule.email?.email.toLowerCase() ?? []));
  const added = emails.filter((email) => {
    const key = email.toLowerCase();
    if (known.has(key)) {
      return false;
    }
    known.add(key);
    return true;
  });

  if (added.length > 0) {
    const writable = Object.fromEntries(
      Object.entries(policy).filter(([field]) => !READ_ONLY_FIELDS.has(field)),
    );
    await client.updatePolicy(
      policyId,
      { ...writable, include: [...include, ...added.map((email) => ({ email: { email } }))] },
      { signal },
    );
  }

  return added;
}
