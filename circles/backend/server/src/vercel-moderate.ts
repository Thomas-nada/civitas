/**
 * Vercel function at `/cron/moderate`: one moderation run per call, which
 * returns before touching the database while `TYPESAFE_API_KEY` is unset.
 * Authenticated as `/cron/refresh` is.
 */

import { getRequestListener } from "@hono/node-server";

import { loadConfig } from "./config";
import { moderationRun } from "./moderate";
import { libsqlBackendStore, tursoClient } from "./store-libsql";

const secret = process.env["CRON_SECRET"];
if (!secret) throw new Error("CRON_SECRET is not set");
const config = loadConfig(process.env);
const store = libsqlBackendStore(tursoClient(process.env));

export default getRequestListener(async (request) => {
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response(null, { status: 401 });
  }
  try {
    await moderationRun(config, store);
    return new Response(null, { status: 204 });
  } catch (e) {
    console.warn(`moderation run failed: ${String(e)}`);
    return new Response(null, { status: 500 });
  }
});
