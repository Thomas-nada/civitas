/**
 * The moderation status at /moderation, linked from nowhere: whether the
 * backend's automated moderation runs, what its last run did, the backlog it
 * left and the last 24 hours, for a maintainer's occasional look. Counts only,
 * as the backend serves them. English only: it is a maintainers' page, not a
 * screen.
 */

import { Match, Show, Switch, createResource, type JSX } from "solid-js";

import { resolveIndexerUrl } from "~/config";
import { usePageTitle } from "~/ui/pageTitle";
import kit from "~/ui/kit.module.css";
import {
  moderationStatus,
  type ModerationHealth,
  type ModerationStatus,
} from "./status";
import css from "./moderation.module.css";

const VERDICT: Record<ModerationStatus, { chip: string; text: string }> = {
  ok: { chip: kit.chipOk, text: "Running" },
  waiting: { chip: kit.chip, text: "No run yet" },
  stale: { chip: kit.chipWarn, text: "No recent run" },
  failing: { chip: kit.chipDanger, text: "Classifier failing" },
  off: { chip: kit.chip, text: "Off" },
};

const EXPLAIN: Record<ModerationStatus, string> = {
  ok: "The last run was recent and reached the classifier.",
  waiting: "Moderation is on, and its first run has not finished yet.",
  stale:
    "No run in the last 15 minutes: the scheduled job is not running, or not finishing. Its logs say why.",
  failing:
    "The last run ended on a classifier error: an outage, or a key it refuses. Items wait, shown, and are retried.",
  off: "This backend has no classifier key, so nothing is classified or hidden automatically.",
};

async function fetchHealth(url: string): Promise<ModerationHealth> {
  const res = await fetch(`${url}/api/moderation`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as ModerationHealth;
}

function ago(seconds: number): string {
  if (seconds < 90) return `${Math.max(0, Math.round(seconds))} s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
  return `${Math.round(seconds / 3600)} h ago`;
}

const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

export default function Moderation(): JSX.Element {
  usePageTitle(() => "Moderation");
  const url = resolveIndexerUrl();
  const [health, { refetch }] = createResource(
    () => url,
    (u) => fetchHealth(u),
  );

  return (
    <main class={css.main} lang="en">
      <h1 class={kit.pageTitle}>Moderation</h1>
      <p class={kit.text}>
        Automated moderation on this network's backend, in counts.
      </p>
      <Switch>
        <Match when={!url}>
          <p class={kit.text}>
            No backend is configured: this app reads the chain directly, and
            nothing is moderated.
          </p>
        </Match>
        <Match when={health.error}>
          <div class={css.status}>
            <span class={kit.chipDanger}>Unavailable</span>
            <span class={kit.small}>The backend did not answer.</span>
            <button class={kit.button} onClick={() => void refetch()}>
              Retry
            </button>
          </div>
        </Match>
        <Match when={health()}>
          {(h) => <Report health={h()} refetch={() => void refetch()} />}
        </Match>
      </Switch>
    </main>
  );
}

function Report(props: {
  health: ModerationHealth;
  refetch: () => void;
}): JSX.Element {
  const status = () => moderationStatus(props.health);
  return (
    <>
      <div class={css.status}>
        <span class={VERDICT[status()].chip}>{VERDICT[status()].text}</span>
        <span class={kit.small}>{EXPLAIN[status()]}</span>
        <button class={kit.button} onClick={() => props.refetch()}>
          Refresh
        </button>
      </div>
      <dl class={css.rows}>
        <Show when={props.health.lastRun}>
          {(run) => (
            <>
              <dt>Last run</dt>
              <dd>
                {ago(run().ageSeconds)}, {(run().durationMs / 1000).toFixed(1)}{" "}
                s, {run().stopped ? `stopped: ${run().stopped}` : "finished"}
                <br />
                {run().classified} classified, {run().hidden} hidden,{" "}
                <span classList={{ [css.warn]: run().failed > 0 }}>
                  {run().failed} failed
                </span>
              </dd>
            </>
          )}
        </Show>
        <Show when={props.health.backlog}>
          {(b) => (
            <>
              <dt>Unclassified</dt>
              <dd>
                {plural(b().unclassifiedSurveys, "survey")},{" "}
                {plural(b().unclassifiedResponses, "response")}, shown meanwhile
              </dd>
              <dt>Failed items</dt>
              <dd>{b().retrying} waiting on a retry</dd>
            </>
          )}
        </Show>
        <dt>Last 24 hours</dt>
        <dd>
          {plural(props.health.last24h.runs, "run")}
          <Show when={props.health.last24h.classifierFailures > 0}>
            <span class={css.warn}>
              {" "}
              ({props.health.last24h.classifierFailures} ended by a classifier
              failure)
            </span>
          </Show>
          <br />
          {props.health.last24h.classified} classified,{" "}
          {props.health.last24h.hidden} hidden, {props.health.last24h.failed}{" "}
          failed
        </dd>
      </dl>
    </>
  );
}
