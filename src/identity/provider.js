/**
 * The provider name stored on every Cloudflare Access login. Provisioning and lookup both use
 * this value so a spelling mismatch cannot refuse valid logins.
 */
export const ACCESS_PROVIDER_NAME = "CloudflareAccess";

/**
 * @typedef {object} ProviderIdentity
 * @property {string} providerName - The identity provider, always `ACCESS_PROVIDER_NAME`.
 * @property {string} providerIdentifier - The identifier within that provider (the email).
 */

/**
 * Extracts the identity from verified Cloudflare Access token claims. This is the single place
 * that knows Access's claim layout; email is the identifier.
 *
 * @param {{ email?: string }} claims - The verified token claims.
 * @returns {ProviderIdentity} The identity the claims describe.
 * @throws {TypeError} If `claims` is not an object or has no non-blank string email claim.
 */
export function extractAccessIdentity(claims) {
  if (claims === null || typeof claims !== "object") {
    throw new TypeError("claims must be an object.");
  }
  const { email } = claims;
  if (typeof email !== "string" || email.trim() === "") {
    throw new TypeError("claims must have a non-blank string email claim.");
  }
  return { providerName: ACCESS_PROVIDER_NAME, providerIdentifier: email };
}
