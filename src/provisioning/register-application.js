import { generateId, ID_PREFIXES } from "../ids/generate-id.js";
import { ApplicationConflictError } from "./application-conflict-error.js";

/**
 * @typedef {object} RegisterApplicationResult
 * @property {string} applicationId - The identifier of the registered application.
 * @property {boolean} created - Whether this call created the application.
 * @property {string[]} addedRoles - The role names this call added, as given by the caller.
 */

function requireText(value, parameter) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${parameter} must be a non-blank string.`);
  }
}

// SQLite's NOCASE collation folds ASCII only, so duplicates must be judged the same way.
function foldAsciiCase(text) {
  return text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

function validateRoles(roles) {
  if (!Array.isArray(roles)) {
    throw new TypeError("roles must be an array of role names.");
  }
  for (const role of roles) {
    requireText(role, "each role name");
  }
  const distinct = new Set(roles.map(foldAsciiCase));
  if (distinct.size !== roles.length) {
    throw new RangeError("roles must not repeat a name, ignoring ASCII case.");
  }
}

function validate(options) {
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object.");
  }
  const { db, name, audience, roles, newId, logger } = options;
  if (typeof db?.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("db must be a D1 database with prepare and batch functions.");
  }
  requireText(name, "name");
  requireText(audience, "audience");
  validateRoles(roles);
  if (newId !== undefined && typeof newId !== "function") {
    throw new TypeError("newId must be a function.");
  }
  if (logger !== undefined && typeof logger.warn !== "function") {
    throw new TypeError("logger must have a warn function.");
  }
}

async function findCollisions(db, name, audience) {
  // Comparisons run in SQL so they use the columns' NOCASE collation, exactly as the
  // UNIQUE constraints do.
  const { results } = await db
    .prepare(
      `SELECT id, name = ? AS is_same_name, audience = ? AS is_same_audience
       FROM applications WHERE name = ? OR audience = ?`,
    )
    .bind(name, audience, name, audience)
    .all();
  return results;
}

function resolveExisting(collisions, name) {
  const [match] = collisions;
  const isConsistent =
    collisions.length === 1 && match.is_same_name === 1 && match.is_same_audience === 1;
  if (collisions.length === 0 || isConsistent) {
    return match?.id;
  }
  throw new ApplicationConflictError(
    `Application "${name}" collides with an existing application that has a different name or audience.`,
  );
}

/**
 * Registers an application and its roles, safely repeatable. An application is identified
 * by name and audience together. Re-running with the same values writes nothing; roles missing
 * from an already-registered application are added; existing rows are never modified. The
 * application's credential is a Worker secret and is deliberately not handled here.
 *
 * All writes go in one D1 batch, so a failure leaves nothing behind.
 *
 * @param {object} options - The registration.
 * @param {{ prepare: Function, batch: Function }} options.db - The D1 database binding.
 * @param {string} options.name - The application name, unique ignoring ASCII case.
 * @param {string} options.audience - The Access audience tag, unique ignoring ASCII case.
 * @param {string[]} options.roles - The role names to ensure exist, which may be empty.
 * @param {{ warn: Function }} [options.logger] - Receives a warning, with the failure, when
 *   the single retry after a failed write begins.
 * @param {(prefix: string) => string} [options.newId] - Creates an identifier for a prefix.
 *   Defaults to `generateId`.
 * @returns {Promise<RegisterApplicationResult>} What the call did.
 * @throws {TypeError} If `options`, `db`, `name`, `audience`, `roles`, a role name, `newId`, or `logger`
 *   is missing or of the wrong type.
 * @throws {RangeError} If `roles` repeats a name, ignoring ASCII case.
 * @throws {ApplicationConflictError} If the name or audience belongs to a different
 *   application than the one the other identifies.
 */
export async function registerApplication(options) {
  validate(options);
  const { db, name, audience, roles, newId = generateId, logger } = options;

  try {
    return await attemptRegistration({ db, name, audience, roles, newId });
  } catch (error) {
    if (error instanceof ApplicationConflictError) {
      throw error;
    }
    // The batch rolls back, so one retry is safe. It covers a concurrent registration that won
    // the race (the retry re-reads and reconciles) and a generated-id collision (the retry
    // draws fresh ids). A second failure propagates.
    warnAboutRetry(logger, { name, audience, error });
    return attemptRegistration({ db, name, audience, roles, newId });
  }
}

// A broken logger must not turn a recoverable failure into a lost retry, and there is no
// other channel left to report its own failure on.
function warnAboutRetry(logger, fields) {
  try {
    logger?.warn("registration failed; retrying once", fields);
  } catch {
    // Intentionally ignored; see above.
  }
}

async function attemptRegistration({ db, name, audience, roles, newId }) {
  const existingId = resolveExisting(await findCollisions(db, name, audience), name);
  const applicationId = existingId ?? newId(ID_PREFIXES.application);
  const created = existingId === undefined;

  const statements = [];
  if (created) {
    statements.push(
      db
        .prepare("INSERT INTO applications (id, name, audience) VALUES (?, ?, ?)")
        .bind(applicationId, name, audience),
    );
  }
  roles.forEach((role) => {
    statements.push(
      db
        .prepare(
          `INSERT INTO roles (id, application_id, name) VALUES (?, ?, ?)
           ON CONFLICT (application_id, name) DO NOTHING`,
        )
        .bind(newId(ID_PREFIXES.role), applicationId, role),
    );
  });

  const results = created || roles.length > 0 ? await db.batch(statements) : [];
  const roleResults = results.slice(created ? 1 : 0);
  const addedRoles = roles.filter((_role, index) => roleResults[index].meta.changes === 1);

  return { applicationId, created, addedRoles };
}
