/**
 * One circle on a page of its own, named by the address: `?v=` or `?t=` are
 * the amounts a share link carries, `?response=<tx>:<index>` is a response to
 * the survey, and `?source=…&author=…` is a circle collected by another site.
 */

import {
  Match,
  Show,
  Switch,
  createMemo,
  createResource,
  type Component,
} from "solid-js";
import { A, useParams, useSearchParams } from "@solidjs/router";
import type { ContentAnchor } from "cip-179";
import { fetchAnchorJson } from "cip-179/content";
import { findSurvey } from "cip-179/domain";

import {
  circleOfAmounts,
  circleOfAnswers,
  circleOfExternal,
  circleSpec,
  type Circle,
} from "~/domain/circle";
import type { ExternalCircle, ExternalSource } from "~/domain/externalCircles";
import { rationaleComment } from "~/domain/rationaleDoc";
import { usePresentation } from "~/enrichment/usePresentation";
import { t } from "~/i18n";
import { useApp } from "~/state";
import { safeExternalHref } from "~/ui/format";
import kit from "~/ui/kit.module.css";
import { usePageTitle } from "~/ui/pageTitle";
import { parseAmounts } from "../../../share/card.ts";
import css from "./circles.module.css";
import { CircleFigure } from "./Figure";
import { fetchExternal, responder } from "./Gallery";
import { ShareButton } from "./ShareButton";

interface Shown {
  readonly circle: Circle;
  /** Whose circle it is, when the address says. */
  readonly who?: string;
  /** Set for a response that anchors a rationale. */
  readonly rationale?: ContentAnchor | undefined;
  /** Set for a circle another site collected. */
  readonly from?: {
    readonly source: ExternalSource;
    readonly circle: ExternalCircle;
  };
}

const one = (v: string | string[] | undefined): string | undefined =>
  Array.isArray(v) ? v[0] : v;

export const CircleDetail: Component = () => {
  const app = useApp();
  const params = useParams<{ key: string }>();
  const [query] = useSearchParams();
  const key = () => decodeURIComponent(params.key);
  const found = app.surveySnapshot(key);
  const survey = createMemo(() => {
    const snap = found.snap();
    return snap ? findSurvey(snap.surveys, key()) : undefined;
  });
  const pres = usePresentation(() => survey()?.record.definition);
  const spec = createMemo(() => {
    const def = pres.def();
    return def ? circleSpec(def) : null;
  });
  usePageTitle(() => t("survey.circleDetailTitle"));

  const response = () => one(query.response);
  const source = () => one(query.source);
  const [bundle] = createResource(
    () => (response() ? survey()?.record.ref : undefined),
    (ref) => app.source.surveyBundle(ref),
  );
  const [external] = createResource(
    () => source() !== undefined,
    fetchExternal,
  );

  const loading = (): boolean =>
    found.loading() ||
    (response() !== undefined && bundle.loading) ||
    (source() !== undefined && external.loading);

  const shown = createMemo((): Shown | null => {
    const s = spec();
    if (!s) return null;
    const ref = response();
    if (ref !== undefined) {
      const rec = (bundle.error ? undefined : bundle())?.responses.find(
        (r) => `${r.txHash}:${r.responseIndex}` === ref,
      );
      const a = rec?.response.answers;
      const circle =
        a?.type === "public" ? circleOfAnswers(s, a.answers) : null;
      return rec && circle
        ? { circle, who: responder(rec), rationale: rec.response.rationale }
        : null;
    }
    const site = source();
    if (site !== undefined) {
      const from = (external() ?? []).find((x) => x.name === site);
      const circle = from?.circles.find((c) => c.author === one(query.author));
      return from && circle
        ? {
            circle: circleOfExternal(s, circle),
            who: circle.author,
            from: { source: from, circle },
          }
        : null;
    }
    const search = new URLSearchParams();
    for (const name of ["v", "t"]) {
      const value = one(query[name]);
      if (value !== undefined) search.set(name, value);
    }
    const amounts = parseAmounts(search);
    const circle = amounts && circleOfAmounts(s, amounts, !search.has("v"));
    return circle ? { circle } : null;
  });

  // Read through the hash check, so the words shown are the ones anchored.
  const [rationale] = createResource(
    () => shown()?.rationale,
    async (anchor) => rationaleComment(await fetchAnchorJson(anchor)),
  );

  const surveyHref = () => `/survey/${encodeURIComponent(key())}`;

  return (
    <main class={css.detail}>
      <A href={surveyHref()} class={kit.back}>
        {t("survey.circleDetailBack")}
      </A>
      <Switch>
        <Match when={shown()}>
          {(s) => (
            <section class={css.mine}>
              <h1 class={css.detailTitle}>{t("survey.circleDetailTitle")}</h1>
              <Show when={s().who}>
                <p class={css.detailWho}>{s().who}</p>
              </Show>
              <CircleFigure
                circle={s().circle.total > 0 ? s().circle : null}
                label={s().who ?? t("survey.circleDetailTitle")}
              />
              <Show when={s().circle.total === 0}>
                <p class={css.status}>{t("survey.circleExternalNoNumbers")}</p>
              </Show>
              <Show when={s().rationale}>
                {(anchor) => (
                  <section class={css.rationale}>
                    <h2 class={css.heading}>{t("survey.circleRationale")}</h2>
                    <Switch>
                      <Match when={rationale.loading}>
                        <p class={css.status}>{t("survey.loading")}</p>
                      </Match>
                      <Match when={!rationale.error && rationale()}>
                        {(words) => <p class={css.rationaleText}>{words()}</p>}
                      </Match>
                      <Match when={true}>
                        <p class={css.status}>
                          {t("survey.circleRationaleUnread")}{" "}
                          <Show when={safeExternalHref(anchor().uri)}>
                            {(href) => (
                              <a
                                href={href()}
                                target="_blank"
                                rel="ugc nofollow noopener noreferrer"
                                class={kit.link}
                              >
                                {t("survey.circleRationaleOpen")}
                              </a>
                            )}
                          </Show>
                        </p>
                      </Match>
                    </Switch>
                  </section>
                )}
              </Show>
              <Show when={s().from}>
                {(from) => (
                  <p class={css.hint}>
                    {t("survey.circlesExternalTitle")}{" "}
                    <a
                      href={from().source.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      class={kit.link}
                    >
                      {from().source.name}
                    </a>
                    <Show when={from().circle.postUrl}>
                      {(url) => (
                        <>
                          {" · "}
                          <a
                            href={url()}
                            target="_blank"
                            rel="noopener noreferrer"
                            class={kit.link}
                          >
                            {t("survey.circleExternalPost")}
                          </a>
                        </>
                      )}
                    </Show>
                  </p>
                )}
              </Show>
              <div class={css.detailActions}>
                <A
                  href={`${surveyHref()}/respond`}
                  class={`${kit.button} ${kit.primary}`}
                >
                  {t("survey.circleDetailDraw")}
                </A>
                <Show when={!s().from && s().circle.total > 0}>
                  <ShareButton
                    circle={s().circle}
                    keyStr={key()}
                    text={t("survey.circlePost")}
                    label={t("survey.circleShare")}
                  />
                </Show>
              </div>
            </section>
          )}
        </Match>
        <Match when={loading()}>
          <p class={css.status}>{t("survey.loading")}</p>
        </Match>
        <Match when={true}>
          <p class={css.status}>{t("survey.circleDetailMissing")}</p>
        </Match>
      </Switch>
    </main>
  );
};
