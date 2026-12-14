/**
 * The body of the backend's `/api/moderation`, typed here because it is not
 * part of `cardano-tessera-client`, and the one-word reading of it.
 */

export interface ModerationHealth {
  readonly enabled: boolean;
  readonly lastRun: {
    readonly ageSeconds: number;
    readonly durationMs: number;
    readonly classified: number;
    readonly hidden: number;
    readonly failed: number;
    readonly stopped: "deadline" | "classifier failed" | null;
  } | null;
  readonly backlog: {
    readonly unclassifiedSurveys: number;
    readonly unclassifiedResponses: number;
    readonly retrying: number;
  } | null;
  readonly last24h: {
    readonly runs: number;
    readonly classified: number;
    readonly hidden: number;
    readonly failed: number;
    readonly classifierFailures: number;
  };
}

export type ModerationStatus = "off" | "waiting" | "failing" | "stale" | "ok";

/**
 * No run for this long reads as stopped: three missed five-minute runs, so one
 * slow or skipped run never trips it.
 */
export const STALE_AFTER_SECONDS = 900;

export function moderationStatus(h: ModerationHealth): ModerationStatus {
  if (!h.enabled) return "off";
  if (!h.lastRun) return "waiting";
  if (h.lastRun.stopped === "classifier failed") return "failing";
  if (h.lastRun.ageSeconds > STALE_AFTER_SECONDS) return "stale";
  return "ok";
}
