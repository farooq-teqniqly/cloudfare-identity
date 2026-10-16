/**
 * @typedef {object} D1Client
 * @property {() => Promise<{ id: string, name: string }[]>} listDatabases - Lists the account's
 *   databases.
 * @property {(name: string) => Promise<{ id: string, name: string }>} createDatabase - Creates
 *   a database.
 */

/**
 * Ensures a database with the given name exists, creating it only when absent.
 *
 * @param {{ client: D1Client, name: string }} options - The Cloudflare client and the database
 *   name.
 * @returns {Promise<{ id: string, created: boolean }>} The database identifier and whether this
 *   call created it.
 * @throws {TypeError} If `client` lacks `listDatabases` or `createDatabase`, or `name` is not a
 *   non-empty string.
 */
export async function provisionDatabase(options) {
  const { client, name } = options ?? {};
  if (typeof client?.listDatabases !== "function" || typeof client.createDatabase !== "function") {
    throw new TypeError("client must have listDatabases and createDatabase functions.");
  }
  if (typeof name !== "string" || name === "") {
    throw new TypeError("name must be a non-empty string.");
  }

  const existing = (await client.listDatabases()).find((database) => database.name === name);
  if (existing) {
    return { id: existing.id, created: false };
  }

  const { id } = await client.createDatabase(name);
  return { id, created: true };
}
