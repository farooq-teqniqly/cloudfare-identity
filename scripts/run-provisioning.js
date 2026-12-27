import { readFile } from "node:fs/promises";
import { getPlatformProxy } from "wrangler";
import { createAccessPolicyClient } from "../src/access/access-policy-client.js";
import { readAccessSettings } from "../src/access/access-settings.js";
import { allowEmails } from "../src/access/allow-emails.js";
import { onboardUsers } from "../src/provisioning/onboard-users.js";

async function main(path) {
  if (!path) {
    console.error("Usage: npm run provision:data -- <path to provisioning JSON file>");
    return 1;
  }
  let settings;
  try {
    settings = readAccessSettings(process.env);
  } catch (error) {
    console.error(error.message);
    return 1;
  }
  let allow;
  if (settings === null) {
    console.info("ACCESS_POLICY_ID is not set; the Access policy will not be updated.");
  } else {
    const { policyId, accountId, apiToken } = settings;
    const client = createAccessPolicyClient({ accountId, apiToken, fetch });
    allow = (emails) => allowEmails({ client, policyId, emails });
  }

  let input;
  try {
    input = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    console.error(`Cannot read ${path}: ${error.message}`);
    return 1;
  }

  const platform = await getPlatformProxy({
    configPath: "wrangler.operator.jsonc",
    remoteBindings: true,
    persist: false,
  });
  try {
    const summary = await onboardUsers({ db: platform.env.DB, input, logger: console, allow });
    console.info(JSON.stringify(summary, null, 2));
    return summary.failures.length === 0 ? 0 : 1;
  } finally {
    await platform.dispose();
  }
}

process.exitCode = await main(process.argv[2]);
