/** How the results page's averages are worked out, and from what. */

import { For, type Component } from "solid-js";

import { t, type MsgKey } from "~/i18n";
import kit from "~/ui/kit.module.css";
import css from "./circles.module.css";

/** Intersect's account of how it will turn circles and DRep input into a revised limit. */
const INTERSECT_POST = "https://x.com/IntersectMBO/status/2133547935497433381";

const SOURCES: readonly { name: string; url: string | null; about: MsgKey }[] =
  [
    { name: "CIP-179", url: null, about: "survey.methodSourceSurvey" },
    {
      name: "cardano-circles.com",
      url: "https://cardano-circles.com/",
      about: "survey.methodSourceCopied",
    },
    {
      name: "cerkoryn.github.io/drep-circles",
      url: "https://cerkoryn.github.io/drep-circles/",
      about: "survey.methodSourceCopied",
    },
    {
      name: "drep.forum/budget-circles",
      url: "https://drep.forum/budget-circles",
      about: "survey.methodSourceForum",
    },
  ];

const PARTS: readonly { title: MsgKey; points: readonly MsgKey[] }[] = [
  {
    title: "survey.methodAllTitle",
    points: ["survey.methodAll1", "survey.methodAll2", "survey.methodAll3"],
  },
  {
    title: "survey.methodDrepTitle",
    points: [
      "survey.methodDrep1",
      "survey.methodDrep2",
      "survey.methodDrep3",
      "survey.methodDrep4",
    ],
  },
];

const NOTES: readonly MsgKey[] = [
  "survey.methodNote1",
  "survey.methodNote2",
  "survey.methodNote3",
  "survey.methodNote4",
  "survey.methodNote5",
];

const External: Component<{ href: string; children: string }> = (props) => (
  <a
    href={props.href}
    target="_blank"
    rel="noopener noreferrer"
    class={kit.link}
  >
    {props.children}
  </a>
);

export const Method: Component = () => (
  <section class={css.guide} aria-labelledby="method-title">
    <h2 class={css.heading} id="method-title">
      {t("survey.methodTitle")}
    </h2>
    <p class={css.hint}>{t("survey.methodWhy")}</p>
    <p class={css.guideNote}>
      <External href={INTERSECT_POST}>{t("survey.methodPost")}</External>
    </p>
    <For each={PARTS}>
      {(part) => (
        <details open>
          <summary>{t(part.title)}</summary>
          <ul class={css.methodList}>
            <For each={part.points}>{(point) => <li>{t(point)}</li>}</For>
          </ul>
        </details>
      )}
    </For>
    <details open>
      <summary>{t("survey.methodSourcesTitle")}</summary>
      <ul class={css.methodList}>
        <For each={SOURCES}>
          {(source) => (
            <li>
              {source.url ? (
                <External href={source.url}>{source.name}</External>
              ) : (
                t("survey.methodSourceSurveyName")
              )}
              {": "}
              {t(source.about)}
            </li>
          )}
        </For>
      </ul>
      <p class={css.guideNote}>{t("survey.methodSourcesFresh")}</p>
    </details>
    <details open>
      <summary>{t("survey.methodNotesTitle")}</summary>
      <ul class={css.methodList}>
        <For each={NOTES}>{(note) => <li>{t(note)}</li>}</For>
      </ul>
    </details>
  </section>
);
