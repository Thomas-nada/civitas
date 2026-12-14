/** One circle in full: the ring with its total, above a row per amount. */

import { For, Show, type Component } from "solid-js";

import type { Circle } from "~/domain/circle";
import { t } from "~/i18n";
import css from "./circles.module.css";
import { Donut, amount, share, sliceColor } from "./Donut";

export const CircleFigure: Component<{
  circle: Circle | null;
  /** Accessible name: whose circle this is. */
  label: string;
}> = (props) => (
  <>
    <div class={css.donut}>
      <Donut circle={props.circle} label={props.label} centre />
    </div>
    <Show when={props.circle}>
      {(circle) => (
        <Show
          when={circle().slices.length > 0}
          fallback={<p class={css.status}>{t("survey.circleTotalOnly")}</p>}
        >
          <table class={css.table}>
            <thead>
              <tr>
                <th scope="col">{t("survey.circleColOption")}</th>
                <th scope="col">{t("survey.circleColAmount")}</th>
                <th scope="col">{t("survey.circleColShare")}</th>
              </tr>
            </thead>
            <tbody>
              <For each={circle().slices}>
                {(s) => (
                  <tr>
                    <td>
                      <span class={css.labelLine}>
                        <span
                          class={css.swatch}
                          style={{ background: sliceColor(s.option) }}
                        />
                        {s.label}
                      </span>
                    </td>
                    <td class={css.num}>{amount(s.value)}</td>
                    <td class={css.num}>{share(s.value, circle().total)}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </Show>
      )}
    </Show>
  </>
);
