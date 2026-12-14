/**
 * The answerable body of the screen, one card per question, and the two
 * contexts respond-ui's components read from.
 */

import { For, Show, type Component, type ParentComponent } from "solid-js";
import type { Question } from "cip-179";
import type { Draft, DraftValue, I18n } from "cardano-tessera-respond-core";
import {
  ClassesContext,
  I18nContext,
  QuestionCard,
  focusPrompt,
  type BodyClasses,
} from "cardano-tessera-respond-ui";

import { t, n, d } from "~/i18n";
import body from "./body.module.css";

/**
 * respond-ui renders class names through {@link ClassesContext}, styled by its
 * own sheet; respond-ui's tests check that sheet styles every one.
 */
const bodyClasses = body as BodyClasses;

/**
 * i18n for the shared question card: the app's own engine wearing
 * respond-core's `I18n` interface — compile-time sound because the app's
 * respond/roles/validation namespaces spread respond-core's catalogs, so every
 * core key is an app key. `t`/`n`/`d` each read the locale signal, so calls stay
 * reactive behind a constant instance.
 */
const bodiesI18n: I18n = { t, n, d };

/** The contexts respond-ui's components read from, around the whole screen. */
/** The form's wording with each question's chip reading as an option. */
const optionsI18n: I18n = {
  ...bodiesI18n,
  t: (key, params) =>
    key === "respond.questionChip"
      ? t("survey.circleOptionChip", params)
      : t(key, params),
};

export const RespondContexts: ParentComponent<{
  /** The questions are ways to answer, so each is labelled an option. */
  options?: boolean;
}> = (props) => (
  <I18nContext.Provider
    value={() => (props.options ? optionsI18n : bodiesI18n)}
  >
    <ClassesContext.Provider value={bodyClasses}>
      {props.children}
    </ClassesContext.Provider>
  </I18nContext.Provider>
);

export const QuestionList: Component<{
  questions: readonly Question[];
  drafts: readonly Draft[];
  /** Filled with each question's prompt, index-aligned. */
  prompts: HTMLElement[];
  onChange: (index: number, value: DraftValue) => void;
  onSkip: (index: number, skipped: boolean) => void;
  /** Whether the questions offer Skip; they do unless false. */
  skippable?: boolean;
  /** What a number typed into question `index`'s grid counts. */
  unit?: (index: number) => string | undefined;
  onSeen: (index: number) => void;
  /** Takes focus past the last question, as a skip or Enter there moves on. */
  pastLast: () => void;
  /** Which questions are on screen; all of them when absent. */
  shown?: (index: number) => boolean;
}> = (props) => {
  const shown = (i: number): boolean => props.shown?.(i) ?? true;
  const step = (from: number, by: 1 | -1): number => {
    let i = from + by;
    while (i >= 0 && i < props.questions.length && !shown(i)) i += by;
    return i;
  };
  const next = (i: number): void => {
    const to = step(i, 1);
    if (to < props.questions.length) focusPrompt(props.prompts[to]);
    else props.pastLast();
  };
  const prev = (i: number): void => {
    const to = step(i, -1);
    if (to >= 0) focusPrompt(props.prompts[to]);
  };
  return (
    <div class={bodyClasses.questionList}>
      <For each={props.questions}>
        {(q, i) => (
          <Show when={shown(i())}>
            <QuestionCard
              q={q}
              index={i()}
              draft={props.drafts[i()]}
              onChange={(v) => props.onChange(i(), v)}
              onSkip={(sk) => props.onSkip(i(), sk)}
              skippable={props.skippable}
              unit={props.unit?.(i())}
              onNext={() => next(i())}
              onPrev={() => prev(i())}
              promptRef={(el) => (props.prompts[i()] = el)}
              onSeen={() => props.onSeen(i())}
            />
          </Show>
        )}
      </For>
    </div>
  );
};
