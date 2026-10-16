import { CONTRACT_VERSIONS } from "./contract-versions.js";

/**
 * Responds to `GET /api/version` with the deployed build and served contract versions.
 *
 * @param {{ version: string, commit: string }} options - The deployed release tag and
 *   abbreviated commit hash.
 * @returns {Response} A `200` JSON response `{ version, commit, versions }`.
 * @throws {TypeError} If `options.version` or `options.commit` is not a non-empty string.
 */
export function handleVersion(options) {
  if (typeof options?.version !== "string" || options.version === "") {
    throw new TypeError("version must be a non-empty string.");
  }
  if (typeof options.commit !== "string" || options.commit === "") {
    throw new TypeError("commit must be a non-empty string.");
  }

  return Response.json({
    version: options.version,
    commit: options.commit,
    versions: CONTRACT_VERSIONS,
  });
}
