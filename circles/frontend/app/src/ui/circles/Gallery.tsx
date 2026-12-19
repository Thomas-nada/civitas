/**
 * Every counted response's circle, sized by its total, followed by the
 * circles other sites have collected, each group under the site it came from.
 */

import {
  For,
  Show,
  createMemo,
  createResource,
  onCleanup,
  type Component,
  type ParentComponent,
} from "solid-js";
import { A } from "@solidjs/router";
import { combine, type Combined } from "~/domain/combined";
import { onePerDrep, type DrepCircle } from "~/domain/drepCircles";
import { drepIdOf } from "~/domain/drepId";
import { Role, type SurveyDefinition } from "cip-179";
import type { ResponseRecord } from "cip-179/domain";

import {
  PALETTE_SIZE,
  circleOfAnswers,
  circleOfExternal,
  circleSpec,
  type Circle,
} from "~/domain/circle";
import { appBase } from "~/config";
import { isBaseline, type ExternalSource } from "~/domain/externalCircles";
import { roleLabel } from "~/ui/format";
import { shortCred } from "~/ui/results/Individual";
import kit from "~/ui/kit.module.css";
import { t } from "~/i18n";
import css from "./circles.module.css";
import { Donut, amount, sliceColor } from "./Donut";
import type { SurveyTab } from "./Tabs";
import { CircleFigure } from "./Figure";
import { ShareButton } from "./ShareButton";

/** The smallest circle keeps this fraction of the largest one's radius. */
const MIN_SCALE = 0.3;

/** The server re-reads the other sites every ten minutes; half that keeps an open page close behind. */
const EXTERNAL_REFRESH_MS = 5 * 60_000;

/** Served by the app's own server; absent where no server answers it. */
export async function fetchExternal(): Promise<ExternalSource[]> {
  try {
    const res = await fetch(`${appBase()}/external-circles.json`);
    return res.ok ? ((await res.json()) as ExternalSource[]) : [];
  } catch {
    return [];
  }
}

/** Each DRep's voting power in millions of ada, from the app's own server; empty where none answers. */
async function fetchDrepPower(ids: string): Promise<Record<string, number>> {
  try {
    const res = await fetch(`${appBase()}/drep-power.json?ids=${ids}`);
    return res.ok ? ((await res.json()) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** A response's author as the gallery names them: role and short credential. */
export const responder = (rec: ResponseRecord): string =>
  `${roleLabel(rec.response.role)} ${shortCred(rec.response.credential)}`;

/** One set of circles averaged: the totals, and the split where there is one. */
const CombinedView: Component<{
  of: Combined;
  title: string;
  hint: string;
  /** The circles are weighted by voting power, which is shown beside their number. */
  byPower?: boolean;
}> = (props) => (
  <section class={css.combined}>
    <h2 class={css.heading}>{props.title}</h2>
    <p class={css.hint}>{props.hint}</p>
    <div class={css.mine}>
      <dl class={css.combinedTotals}>
        <div>
          <dt>{t("survey.combinedMean")}</dt>
          <dd>{amount(props.of.meanTotal)}</dd>
        </div>
        <div>
          <dt>{t("survey.combinedMedian")}</dt>
          <dd>{amount(props.of.medianTotal)}</dd>
        </div>
        <div>
          <dt>
            {t(
              props.byPower
                ? "survey.combinedDrepVoices"
                : "survey.combinedVoices",
            )}
          </dt>
          <dd>{props.of.voices}</dd>
        </div>
        <Show when={props.byPower}>
          <div>
            <dt>{t("survey.combinedPower")}</dt>
            <dd>{amount(Math.round(props.of.weight))}</dd>
          </div>
        </Show>
      </dl>
      <Show when={props.of.split}>
        {(split) => (
          <>
            <p class={css.status}>
              {t("survey.combinedSplit", { count: props.of.splitVoices })}
            </p>
            <CircleFigure circle={split()} label={props.title} />
          </>
        )}
      </Show>
    </div>
  </section>
);

export const CircleGallery: ParentComponent<{
  def: SurveyDefinition;
  keyStr: string;
  records: readonly ResponseRecord[];
  /** The page's open tab; without one every part shows. */
  tab?: SurveyTab | undefined;
}> = (props) => {
  const on = (tab: SurveyTab): boolean =>
    props.tab === undefined || props.tab === tab;
  const spec = createMemo(() => circleSpec(props.def));
  const circles = createMemo(() => {
    const s = spec();
    if (!s) return [];
    return props.records.flatMap((rec) => {
      const a = rec.response.answers;
      const circle = a.type === "public" ? circleOfAnswers(s, a.answers) : null;
      return circle ? [{ rec, circle }] : [];
    });
  });
  const [fetched, { refetch }] = createResource<ExternalSource[], boolean>(
    () => spec() !== null,
    // A refresh that finds nothing keeps the circles already shown.
    async (_, { value }) => {
      const sources = await fetchExternal();
      return sources.length > 0 ? sources : (value ?? sources);
    },
  );
  const refresh = (): void => {
    if (document.visibilityState === "visible") void refetch();
  };
  const refresher = setInterval(refresh, EXTERNAL_REFRESH_MS);
  onCleanup(() => clearInterval(refresher));
  // A site whose categories are not this survey's is about something else.
  const external = createMemo(() => {
    const s = spec();
    if (!s) return [];
    return (fetched() ?? [])
      .map((source) => ({
        source,
        circles: source.circles.map((from) => ({
          from,
          circle: circleOfExternal(s, from),
        })),
      }))
      .filter((group) =>
        group.circles.some(({ circle }) =>
          circle.slices.some((slice) => slice.option < s.labels.length),
        ),
      );
  });
  const largest = createMemo(() =>
    Math.max(
      0,
      ...circles().map((c) => c.circle.total),
      ...external().flatMap((g) => g.circles.map((c) => c.circle.total)),
    ),
  );
  // Area, not radius, follows the total.
  const scale = (circle: Circle): number =>
    Math.max(MIN_SCALE, Math.sqrt(circle.total / largest()));
  const who = responder;
  const detail = (search: Record<string, string>): string =>
    `/survey/${encodeURIComponent(props.keyStr)}/circle?${new URLSearchParams(search)}`;

  const surveyOnly = createMemo(() => {
    const s = spec();
    return s
      ? combine(
          s,
          circles().map((c) => c.circle),
        )
      : null;
  });
  const combined = createMemo(() => {
    const s = spec();
    return s
      ? combine(s, [
          ...circles().map((c) => c.circle),
          ...external().flatMap((g) =>
            g.circles.filter((c) => !isBaseline(c.from)).map((c) => c.circle),
          ),
        ])
      : null;
  });
  const drepCircles = createMemo(() =>
    onePerDrep([
      ...circles().flatMap(({ rec, circle }): DrepCircle[] =>
        rec.response.role === Role.DRep
          ? [
              {
                drepId: drepIdOf(rec.response.credential),
                circle,
                signed: true,
                postedOn: null,
              },
            ]
          : [],
      ),
      ...external().flatMap((g) =>
        g.circles.flatMap(({ from, circle }): DrepCircle[] =>
          from.drepId && !isBaseline(from)
            ? [
                {
                  drepId: from.drepId,
                  circle,
                  signed: false,
                  postedOn: from.postedOn,
                },
              ]
            : [],
        ),
      ),
    ]),
  );
  const [power] = createResource(
    () =>
      drepCircles()
        .map((c) => c.drepId)
        .sort()
        .join(",") || null,
    fetchDrepPower,
  );
  const byDrepPower = createMemo(() => {
    const s = spec();
    const ada = power();
    const drawn = drepCircles();
    return s && ada
      ? combine(
          s,
          drawn.map((c) => c.circle),
          drawn.map((c) => ada[c.drepId] ?? 0),
        )
      : null;
  });

  return (
    <>
      <Show when={on("results") && combined()}>
        {(all) => (
          <>
            <h2 class={css.sectionTitle}>{t("survey.combinedHeading")}</h2>
            <Show when={props.tab}>
              <p class={css.hint}>
                <A
                  href={`/survey/${encodeURIComponent(props.keyStr)}?tab=method`}
                  class={kit.link}
                >
                  {t("survey.combinedHow")}
                </A>
              </p>
            </Show>
            <div class={css.combinedPair}>
              <CombinedView
                of={all()}
                title={t("survey.combinedTitle")}
                hint={t("survey.combinedHint")}
              />
              <Show when={byDrepPower()}>
                {(dreps) => (
                  <CombinedView
                    of={dreps()}
                    title={t("survey.combinedDrepTitle")}
                    hint={t("survey.combinedDrepHint")}
                    byPower
                  />
                )}
              </Show>
              <Show when={surveyOnly()}>
                {(own) => (
                  <CombinedView
                    of={own()}
                    title={t("survey.combinedSurveyTitle")}
                    hint={t("survey.combinedSurveyHint")}
                  />
                )}
              </Show>
            </div>
          </>
        )}
      </Show>
      {props.children}
      <Show
        when={on("circles") && (circles().length > 0 || external().length > 0)}
      >
        <section class={css.section}>
          <h2 class={css.heading}>{t("survey.circlesTitle")}</h2>
          <p class={css.hint}>{t("survey.circlesHint")}</p>
          <ul class={css.legend}>
            <For each={spec()!.labels.slice(0, PALETTE_SIZE)}>
              {(label, i) => (
                <li>
                  <span
                    class={css.swatch}
                    style={{ background: sliceColor(i()) }}
                  />
                  {label}
                </li>
              )}
            </For>
          </ul>
          <div class={css.gallery}>
            <For each={circles()}>
              {({ rec, circle }) => (
                <div class={css.tile}>
                  <A
                    href={detail({
                      response: `${rec.txHash}:${rec.responseIndex}`,
                    })}
                    class={css.tileLink}
                  >
                    <Donut
                      circle={circle}
                      label={who(rec)}
                      scale={scale(circle)}
                    />
                  </A>
                  <span class={css.who}>{who(rec)}</span>
                  <span class={css.total}>{amount(circle.total)}</span>
                  <ShareButton
                    circle={circle}
                    keyStr={props.keyStr}
                    text={t("survey.circlePost")}
                    label={t("survey.circleShare")}
                  />
                </div>
              )}
            </For>
          </div>
          <Show when={external().length > 0}>
            <h2 class={css.sectionTitle}>{t("survey.circlesOthersTitle")}</h2>
          </Show>
          <For each={external()}>
            {(group) => (
              <section class={css.source}>
                <h3 class={css.sourceHeading}>
                  {t("survey.circlesExternalTitle")}{" "}
                  <a
                    href={group.source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    class={kit.link}
                  >
                    {group.source.name}
                  </a>
                </h3>
                <p class={css.hint}>{t("survey.circlesExternalHint")}</p>
                <div class={css.gallery}>
                  <For each={group.circles}>
                    {({ from, circle }) => (
                      <div class={`${css.tile} ${css.external}`}>
                        <A
                          href={detail({
                            source: group.source.name,
                            author: from.author,
                          })}
                          class={css.tileLink}
                        >
                          <Donut
                            circle={circle.total > 0 ? circle : null}
                            label={from.author}
                            scale={scale(circle)}
                          />
                        </A>
                        <span class={css.author}>{from.author}</span>
                        <span class={css.total}>
                          {circle.total > 0
                            ? amount(circle.total)
                            : t("survey.circleExternalNoNumbers")}
                        </span>
                        <Show when={from.postUrl}>
                          {(url) => (
                            <a
                              href={url()}
                              target="_blank"
                              rel="noopener noreferrer"
                              class={kit.link}
                            >
                              {t("survey.circleExternalPost")}
                            </a>
                          )}
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
              </section>
            )}
          </For>
        </section>
      </Show>
    </>
  );
};
