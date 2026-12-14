/**
 * The sticky submit bar and the receipt that replaces the form once a response
 * is on its way.
 */

import { Show, type Component } from "solid-js";
import { useNavigate } from "@solidjs/router";
import type { KeptDraft } from "cardano-tessera-respond-core";
import {
  LeftNote,
  ProgressSquares,
  SkipConfirm,
  type Finish,
  type Left,
  type QuestionProgress,
} from "cardano-tessera-respond-ui";

import { SubmissionReceipt } from "~/ui/components/SubmissionReceipt";
import { t } from "~/i18n";
import body from "./body.module.css";
import kit from "~/ui/kit.module.css";
import css from "./respond.module.css";

export const SubmitBar: Component<{
  /** Each question's state. */
  progress: readonly QuestionProgress[];
  /** Index-aligned with `progress`, for whether each question was seen. */
  drafts: readonly KeptDraft[];
  left: Left;
  /** At least one question carries a recorded answer (not all-skipped). */
  answered: boolean;
  finish: Finish;
  replacing: boolean;
  submitting: boolean;
  mismatch: boolean;
  /** Why submitting is impossible, if it is — shown as a note, disables the button. */
  blocked?: string | undefined;
  /** Submitting is still possible but time-critical (deadline within minutes). */
  warning?: string | undefined;
  network: string;
  idleText: string;
  busyText: string;
  /** True when submitting would queue the response rather than sign it now. */
  queueing: boolean;
  /** There is no cart to add to: the response is signed outside the app. */
  cartless?: boolean;
  onSubmit: () => void;
  onQueue: () => void;
  submitRef: (el: HTMLButtonElement) => void;
}> = (props) => {
  const enabled = () =>
    props.finish.ready() &&
    !props.mismatch &&
    !props.blocked &&
    !props.submitting;
  let button: HTMLButtonElement | undefined;
  return (
    <div class={css.submitBar}>
      <div class={css.submitInner}>
        <ProgressSquares
          progress={props.progress}
          drafts={props.drafts}
          onGoTo={props.finish.goTo}
          scroll
        />
        <Show
          when={props.finish.asking() === "skip"}
          fallback={
            <>
              <div class={body.submitStatus}>
                <LeftNote
                  left={props.left}
                  answered={props.answered}
                  calling={props.finish.asking() === "answerOne"}
                  onGoTo={props.finish.goTo}
                />
                <Show when={props.replacing}>
                  <span class={body.replacesNote}>
                    {t("respond.replacesNote")}
                  </span>
                </Show>
                <Show when={props.mismatch}>
                  <span class={body.mismatchNote}>
                    {t("respond.switchNetwork", { network: props.network })}
                  </span>
                </Show>
                <Show when={props.blocked}>
                  {(note) => <span class={body.mismatchNote}>{note()}</span>}
                </Show>
                <Show when={props.warning}>
                  {(note) => <span class={body.mismatchNote}>{note()}</span>}
                </Show>
              </div>
              <div class={css.submitActions}>
                <Show when={!props.queueing && !props.cartless}>
                  <button
                    onClick={() => props.finish.finish(props.onQueue)}
                    disabled={!enabled()}
                    class={kit.button}
                  >
                    {t("cart.addToCart")}
                  </button>
                </Show>
                <button
                  ref={(el) => {
                    button = el;
                    props.submitRef(el);
                  }}
                  onClick={() =>
                    props.finish.finish(
                      props.queueing ? props.onQueue : props.onSubmit,
                    )
                  }
                  disabled={!enabled()}
                  class={`${kit.button} ${props.queueing ? kit.primary : kit.cta}`}
                >
                  {props.submitting
                    ? props.busyText
                    : props.queueing
                      ? t("cart.addToCart")
                      : props.idleText}
                </button>
              </div>
            </>
          }
        >
          <SkipConfirm
            unanswered={props.left.unanswered}
            onSkip={() => {
              props.finish.skipAndFinish();
              button?.focus();
            }}
            onGoTo={props.finish.goTo}
          />
        </Show>
      </div>
    </div>
  );
};

export const SubmittedPanel: Component<{ hash: string; surveyKey: string }> = (
  props,
) => {
  const navigate = useNavigate();
  return (
    <SubmissionReceipt
      title={t("respond.submittedTitle")}
      body={t("respond.submittedText")}
      hash={props.hash}
      actions={[
        {
          label: t("respond.viewResults"),
          onClick: () =>
            navigate(`/survey/${encodeURIComponent(props.surveyKey)}`),
        },
      ]}
    />
  );
};
