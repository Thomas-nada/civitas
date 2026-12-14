/**
 * Automated moderation's state (ARCHITECTURE.md §11):
 *
 *   moderation status
 *
 * The last run's record and the last 24 hours' totals, as the status page
 * shows them, plus the threshold in force and the cost. Counts only, never a
 * key or a classifier's error text, so it can run where `hide` runs. Reads Turso when `TURSO_DATABASE_URL` is set, else the SQLite
 * file of `NETWORK`. Never reads `.env`.
 */

import { JEV_VERSION } from "cardano-tessera-moderation";

import { loadConfig } from "./config";
import { hideThreshold } from "./moderate";
import { libsqlBackendStore, tursoClient } from "./store-libsql";
import { openBackendStore } from "./store-node";

const USAGE = "usage: moderation status";
const DAY_SECONDS = 86_400;

const [command, ...rest] = process.argv.slice(2);
if (command !== "status" || rest.length > 0) {
  console.error(USAGE);
  process.exit(2);
}

const config = loadConfig(process.env);
const store = process.env["TURSO_DATABASE_URL"]
  ? libsqlBackendStore(tursoClient(process.env))
  : openBackendStore(config.dbPath);
try {
  const now = Math.floor(Date.now() / 1000);
  const [last, day] = await Promise.all([
    store.lastModerationRun(),
    store.moderationTotalsSince(now - DAY_SECONDS),
  ]);
  const { name: provider, model } = JEV_VERSION;
  const lines = [
    `Classifier ${provider} (${model}), hiding at ${hideThreshold(config)}`,
  ];
  if (!last) {
    lines.push("No run recorded");
  } else {
    const at = new Date(last.startedAt * 1000).toISOString();
    lines.push(
      `Last run ${at}: ${last.classified} classified, ${last.hidden} hidden, ` +
        `${last.failed} failed, ${last.stopped ? `stopped: ${last.stopped}` : "finished"}`,
      `Unclassified then, shown meanwhile: ${last.unclassifiedSurveys} surveys, ${last.unclassifiedResponses} responses`,
      `Failed, retrying: ${last.retrying}`,
    );
  }
  lines.push(
    `Last 24 h: ${day.runs} runs (${day.classifierFailures} ended by a classifier failure), ` +
      `${day.classified} classified, ${day.hidden} hidden, ${day.cost.toFixed(4)} USD`,
  );
  console.log(lines.join("\n"));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
} finally {
  store.close();
}
