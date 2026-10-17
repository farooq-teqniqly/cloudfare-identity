import { readFile } from "node:fs/promises";
import { getPlatformProxy } from "wrangler";
import { runProvisioning } from "../src/provisioning/run-provisioning.js";

async function main(path) {
  if (!path) {
    console.error("Usage: npm run provision:data -- <path to provisioning JSON file>");
    return 1;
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
    const summary = await runProvisioning({ db: platform.env.DB, input, logger: console });
    console.info(JSON.stringify(summary, null, 2));
    return summary.failures.length === 0 ? 0 : 1;
  } finally {
    await platform.dispose();
  }
}

process.exitCode = await main(process.argv[2]);
