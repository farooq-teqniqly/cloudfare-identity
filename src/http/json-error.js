/**
 * Builds the standard JSON error response used for every non-200 reply.
 *
 * @param {number} status - HTTP status code, an integer from 400 to 599.
 * @param {string} message - Human-readable error message.
 * @returns {Response} A JSON response with body `{ "error": message }`.
 * @throws {TypeError} If `status` is not an integer or `message` is not a non-empty string.
 * @throws {RangeError} If `status` is outside 400 to 599.
 */
export function jsonError(status, message) {
  if (!Number.isInteger(status)) {
    throw new TypeError("status must be an integer.");
  }
  if (status < 400 || status > 599) {
    throw new RangeError("status must be between 400 and 599.");
  }
  if (typeof message !== "string" || message === "") {
    throw new TypeError("message must be a non-empty string.");
  }

  return Response.json({ error: message }, { status });
}
