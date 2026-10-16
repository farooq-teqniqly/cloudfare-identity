import { runProvision } from "../src/provision/run-provision.js";

process.exitCode = await runProvision({ env: process.env, fetch, logger: console });
