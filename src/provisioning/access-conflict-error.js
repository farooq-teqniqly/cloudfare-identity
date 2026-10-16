/**
 * Thrown when a user already has access to an application with a different role.
 */
export class AccessConflictError extends Error {
  /**
   * @param {string} message - A description of the collision.
   * @param {object} [options] - Standard `Error` options.
   */
  constructor(message, options) {
    super(message, options);
    this.name = "AccessConflictError";
  }
}
