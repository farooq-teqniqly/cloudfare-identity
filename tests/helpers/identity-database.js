import { readFile } from "node:fs/promises";
import { getPlatformProxy } from "wrangler";

const MIGRATION_PATH = new URL("../../migrations/0001_identity_schema.sql", import.meta.url);
const TABLES = ["access", "logins", "roles", "users", "applications"];

/**
 * Opens an in-memory D1 database and returns helpers to reset it to the migrated schema.
 *
 * @returns {Promise<{ db: object, reset: () => Promise<void>, dispose: () => Promise<void> }>}
 *   The D1 binding, a function that drops and recreates every table, and a disposer.
 */
export async function openIdentityDatabase() {
  const platform = await getPlatformProxy({ persist: false });
  const { DB: db } = platform.env;
  const statements = (await readFile(MIGRATION_PATH, "utf8"))
    .split(/\n\s*\n/)
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);

  return {
    db,
    reset: async () => {
      await db.batch(TABLES.map((table) => db.prepare(`DROP TABLE IF EXISTS ${table}`)));
      await db.batch(statements.map((statement) => db.prepare(statement)));
    },
    dispose: () => platform.dispose(),
  };
}
