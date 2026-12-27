import { ACCESS_PROVIDER_NAME } from "../identity/provider.js";
import { generateId, ID_PREFIXES } from "../ids/generate-id.js";
import { AccessConflictError } from "./access-conflict-error.js";

/**
 * @typedef {object} ProvisionUserResult
 * @property {string} userId - The identifier of the user the login belongs to.
 * @property {boolean} created - Whether this call created the login and its user.
 * @property {boolean} accessGranted - Whether this call recorded the access.
 */

// Deliberately loose: it only catches entries the Access policy API would reject as a batch.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

function requireText(value, parameter) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${parameter} must be a non-blank string.`);
  }
}

function validate(options) {
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object.");
  }
  const { db, email, applicationName, roleName, newId, logger } = options;
  if (typeof db?.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("db must be a D1 database with prepare and batch functions.");
  }
  requireText(email, "email");
  // A stored login with stray whitespace is a distinct identifier that no Access token matches.
  if (email !== email.trim()) {
    throw new TypeError("email must not have leading or trailing whitespace.");
  }
  if (!EMAIL_SHAPE.test(email)) {
    throw new TypeError("email must be an email address.");
  }
  requireText(applicationName, "applicationName");
  requireText(roleName, "roleName");
  if (newId !== undefined && typeof newId !== "function") {
    throw new TypeError("newId must be a function.");
  }
  if (logger !== undefined && typeof logger?.warn !== "function") {
    throw new TypeError("logger must have a warn function.");
  }
}

// Names and identifiers are compared in SQL so they use the columns' NOCASE collation, exactly
// as the UNIQUE constraints do.
async function findRole(db, applicationName, roleName) {
  const found = await db
    .prepare(
      `SELECT applications.id AS application_id, roles.id AS role_id
       FROM applications
       LEFT JOIN roles ON roles.application_id = applications.id AND roles.name = ?
       WHERE applications.name = ?`,
    )
    .bind(roleName, applicationName)
    .first();
  if (found === null) {
    throw new RangeError(`applicationName "${applicationName}" is not a registered application.`);
  }
  if (found.role_id === null) {
    throw new RangeError(`roleName "${roleName}" is not a role of "${applicationName}".`);
  }
  return found;
}

async function findLoginUserId(db, email) {
  const login = await db
    .prepare("SELECT user_id FROM logins WHERE provider_name = ? AND provider_identifier = ?")
    .bind(ACCESS_PROVIDER_NAME, email)
    .first();
  return login?.user_id;
}

async function findAccessRoleId(db, userId, applicationId) {
  const access = await db
    .prepare("SELECT role_id FROM access WHERE user_id = ? AND application_id = ?")
    .bind(userId, applicationId)
    .first();
  return access?.role_id;
}

/**
 * Adds a user's Cloudflare Access login and their access to one application, safely repeatable.
 * Re-running with the same values writes nothing; an existing login is reused, so granting a
 * second application only adds the access row. Existing rows are never modified.
 *
 * A new login and its user are written together with the access in one D1 batch, so a failure
 * leaves nothing behind and a retry starts clean. A failed write is retried once with fresh reads,
 * which reconciles a concurrent call that provisioned the same login or access first.
 *
 * @param {object} options - The provisioning request.
 * @param {{ prepare: Function, batch: Function }} options.db - The D1 database binding.
 * @param {string} options.email - The user's email, the Access login identifier, unique
 *   ignoring ASCII case.
 * @param {string} options.applicationName - The registered application to grant access to.
 * @param {string} options.roleName - The role, within that application, the user holds.
 * @param {{ warn: Function }} [options.logger] - Receives a warning, with the failure, when
 *   the single retry after a failed write begins.
 * @param {(prefix: string) => string} [options.newId] - Creates an identifier for a prefix.
 *   Defaults to `generateId`.
 * @returns {Promise<ProvisionUserResult>} What the call did.
 * @throws {TypeError} If `options`, `db`, `email`, `applicationName`, `roleName`, `newId`, or `logger` is
 *   missing or of the wrong type, or if `email` is not an email address or has leading or
 *   trailing whitespace.
 * @throws {RangeError} If the application is not registered or the role is not one of its roles.
 * @throws {AccessConflictError} If the user already has access to the application with a
 *   different role.
 */
export async function provisionUser(options) {
  validate(options);
  const { db, email, applicationName, roleName, newId = generateId, logger } = options;

  const role = await findRole(db, applicationName, roleName);

  try {
    return await attemptProvisioning({ db, email, applicationName, newId, role });
  } catch (error) {
    if (error instanceof AccessConflictError) {
      throw error;
    }
    // The batch rolls back, so one retry is safe. It covers a concurrent call that won the race
    // (the retry re-reads and reconciles) and a generated-id collision (the retry draws a fresh
    // id). A second failure propagates. The role is resolved again because a rename between
    // attempts must not grant a role that no longer matches roleName.
    warnAboutRetry(logger, { email, applicationName, roleName, error });
    const freshRole = await findRole(db, applicationName, roleName);
    return attemptProvisioning({ db, email, applicationName, newId, role: freshRole });
  }
}

// A broken logger must not turn a recoverable failure into a lost retry, and there is no
// other channel left to report its own failure on.
function warnAboutRetry(logger, fields) {
  try {
    logger?.warn("provisioning failed; retrying once", fields);
  } catch {
    // Intentionally ignored; see above.
  }
}

async function attemptProvisioning({ db, email, applicationName, newId, role }) {
  const { application_id: applicationId, role_id: roleId } = role;
  const existingUserId = await findLoginUserId(db, email);
  const created = existingUserId === undefined;
  const userId = existingUserId ?? newId(ID_PREFIXES.user);

  const existingRoleId = created ? undefined : await findAccessRoleId(db, userId, applicationId);
  if (existingRoleId !== undefined && existingRoleId !== roleId) {
    throw new AccessConflictError(
      `"${email}" already has access to "${applicationName}" with a different role.`,
    );
  }
  const accessGranted = existingRoleId === undefined;

  const statements = [];
  if (created) {
    statements.push(
      db.prepare("INSERT INTO users (id) VALUES (?)").bind(userId),
      db
        .prepare(
          "INSERT INTO logins (user_id, provider_name, provider_identifier) VALUES (?, ?, ?)",
        )
        .bind(userId, ACCESS_PROVIDER_NAME, email),
    );
  }
  if (accessGranted) {
    statements.push(
      db
        .prepare("INSERT INTO access (user_id, application_id, role_id) VALUES (?, ?, ?)")
        .bind(userId, applicationId, roleId),
    );
  }
  if (statements.length > 0) {
    await db.batch(statements);
  }

  return { userId, created, accessGranted };
}
