import { provisionUser } from "./provision-user.js";
import { registerApplication } from "./register-application.js";

/**
 * @typedef {object} ProvisioningFailure
 * @property {string} entry - The input entry that failed, such as `users[3]`.
 * @property {string} message - Why the entry was not provisioned.
 */

/**
 * @typedef {object} ProvisioningSummary
 * @property {number} applicationsCreated - Applications this run registered.
 * @property {number} rolesAdded - Roles this run added across all applications.
 * @property {number} usersCreated - Logins, with their users, this run created.
 * @property {number} accessGranted - Access rows this run recorded.
 * @property {ProvisioningFailure[]} failures - Entries that were not provisioned.
 */

function validate(options) {
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object.");
  }
  const { db, input, logger } = options;
  if (typeof db?.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("db must be a D1 database with prepare and batch functions.");
  }
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("input must be an object.");
  }
  for (const list of ["applications", "users"]) {
    if (input[list] !== undefined && !Array.isArray(input[list])) {
      throw new TypeError(`input.${list} must be an array.`);
    }
  }
  if (typeof logger?.warn !== "function") {
    throw new TypeError("logger must have a warn function.");
  }
}

function requireObject(entry, label) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    throw new TypeError(`${label} must be an object.`);
  }
}

/**
 * Applies a provisioning file's applications, then its users, through the same functions the
 * unit tests exercise. Each entry is handled on its own: one that is malformed or refused is
 * logged and reported, nothing is written for it, and the rest still run. Re-running the same
 * input changes nothing.
 *
 * @param {object} options - The run.
 * @param {{ prepare: Function, batch: Function }} options.db - The D1 database binding.
 * @param {{ applications?: object[], users?: object[] }} options.input - The parsed file.
 *   Each application is `{ name, audience, roles }` and each user is
 *   `{ email, applicationName, roleName }`.
 * @param {{ warn: Function }} options.logger - Receives a warning for every failed entry.
 * @returns {Promise<ProvisioningSummary>} What the run did and which entries failed.
 * @throws {TypeError} If `options`, `db`, `input`, its lists, or `logger` is missing or of the
 *   wrong type.
 */
export async function runProvisioning(options) {
  validate(options);
  const { db, input, logger } = options;
  const summary = {
    applicationsCreated: 0,
    rolesAdded: 0,
    usersCreated: 0,
    accessGranted: 0,
    failures: [],
  };

  const attempt = async (entry, action) => {
    try {
      await action();
    } catch (error) {
      summary.failures.push({ entry, message: error.message });
      try {
        logger.warn("provisioning entry failed", { entry, message: error.message });
      } catch {
        // A broken log sink must not stop the remaining entries; the failure is already recorded.
      }
    }
  };

  for (const [index, application] of (input.applications ?? []).entries()) {
    const entry = `applications[${index}]`;
    await attempt(entry, async () => {
      requireObject(application, entry);
      const { name, audience, roles } = application;
      const result = await registerApplication({ db, name, audience, roles, logger });
      summary.applicationsCreated += result.created ? 1 : 0;
      summary.rolesAdded += result.addedRoles.length;
    });
  }

  for (const [index, user] of (input.users ?? []).entries()) {
    const entry = `users[${index}]`;
    await attempt(entry, async () => {
      requireObject(user, entry);
      const { email, applicationName, roleName } = user;
      const result = await provisionUser({ db, email, applicationName, roleName, logger });
      summary.usersCreated += result.created ? 1 : 0;
      summary.accessGranted += result.accessGranted ? 1 : 0;
    });
  }

  return summary;
}
