import { setTimeout as sleep } from "node:timers/promises";
import { runVerifyStamp } from "../src/deploy/run-verify-stamp.js";

process.exitCode = await runVerifyStamp({ env: process.env, fetch, sleep, logger: console });
