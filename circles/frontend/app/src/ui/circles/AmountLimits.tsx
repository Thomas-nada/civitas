/**
 * The span each amount may take, said up front, and the amounts drafted
 * outside it: the survey refuses those, and the form only says "not finished".
 */

import { Show, type Component } from "solid-js";

import type { AmountLimits } from "~/domain/circle";
import { t } from "~/i18n";
import css from "./circles.module.css";
import { amount } from "./Donut";

export const AmountLimitsNote: Component<{ limits: AmountLimits }> = (
  props,
) => (
  <Show
    when={props.limits.outside.length > 0}
    fallback={
      <p class={css.status}>
        {t("survey.circleLimits", {
          min: amount(props.limits.min),
          max: amount(props.limits.max),
        })}
      </p>
    }
  >
    <p class={css.limitsProblem} role="alert">
      {t("survey.circleLimitsOutside", {
        min: amount(props.limits.min),
        max: amount(props.limits.max),
        options: props.limits.outside.join(", "),
      })}
    </p>
  </Show>
);
