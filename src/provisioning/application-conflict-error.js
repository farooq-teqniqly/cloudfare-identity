/**
 * Thrown when an application to register collides with a different existing application.
 */
export class ApplicationConflictError extends Error {
  /**
   * @param {string} message - A description of the collision.
   * @param {object} [options] - Standard `Error` options.
   */
  constructor(message, options) {
    super(message, options);
    this.name = "ApplicationConflictError";
  }
}
