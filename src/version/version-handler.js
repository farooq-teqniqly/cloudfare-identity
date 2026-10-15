import { CONTRACT_VERSIONS } from "./contract-versions.js";

/**
 * Responds to `GET /api/version` with the deployed build stamp and served contract versions.
 *
 * @param {{ build: string }} options - The deployed build stamp.
 * @returns {Response} A `200` JSON response `{ build, versions }`.
 * @throws {TypeError} If `options.build` is not a non-empty string.
 */
export function handleVersion(options) {
  if (typeof options?.build !== "string" || options.build === "") {
    throw new TypeError("build must be a non-empty string.");
  }

  return Response.json({ build: options.build, versions: CONTRACT_VERSIONS });
}
