/** How to answer the survey, for each kind of DRep, on the survey's own page. */

import { For, type Component } from "solid-js";

import { t, type MsgKey } from "~/i18n";
import css from "./circles.module.css";

const WAYS: readonly { title: MsgKey; steps: readonly MsgKey[] }[] = [
  {
    title: "survey.guideWalletTitle",
    steps: [
      "survey.guideWallet1",
      "survey.guideWallet2",
      "survey.guideAnswer",
      "survey.guideWallet4",
    ],
  },
  {
    title: "survey.guideCliTitle",
    steps: [
      "survey.guideCli1",
      "survey.guideAnswer",
      "survey.guideCli3",
      "survey.guideCli4",
    ],
  },
  {
    title: "survey.guideScriptTitle",
    steps: [
      "survey.guideCli1",
      "survey.guideAnswer",
      "survey.guideScript3",
      "survey.guideScript4",
    ],
  },
];

export const Guide: Component = () => (
  <section class={css.guide} aria-labelledby="guide-title">
    <h2 class={css.heading} id="guide-title">
      {t("survey.guideTitle")}
    </h2>
    <p class={css.hint}>{t("survey.guideIntro")}</p>
    <For each={WAYS}>
      {(way) => (
        <details>
          <summary>{t(way.title)}</summary>
          <ol>
            <For each={way.steps}>{(step) => <li>{t(step)}</li>}</For>
          </ol>
        </details>
      )}
    </For>
    <p class={css.guideNote}>{t("survey.guideAfter")}</p>
  </section>
);
