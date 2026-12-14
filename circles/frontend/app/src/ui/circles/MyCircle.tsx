/** The circle the answers being drafted draw, above its figures. */

import { For, Show, type Component } from "solid-js";

import type { Circle } from "~/domain/circle";
import { t } from "~/i18n";
import css from "./circles.module.css";
import { Donut, amount, share, sliceColor } from "./Donut";
import { ShareButton } from "./ShareButton";

export const MyCircle: Component<{
  circle: Circle | null;
  keyStr: string;
}> = (props) => (
  <section class={css.mine} aria-label={t("survey.circleMine")}>
    <h2 class={css.heading}>{t("survey.circleMine")}</h2>
    <div class={css.donut}>
      <Donut circle={props.circle} label={t("survey.circleMine")} centre />
    </div>
    <Show
      when={props.circle}
      fallback={<p class={css.status}>{t("survey.circleMineEmpty")}</p>}
    >
      {(circle) => (
        <>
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
          <ShareButton
            circle={circle()}
            keyStr={props.keyStr}
            text={t("survey.circlePost")}
            label={t("survey.circleShareMine")}
          />
        </>
      )}
    </Show>
  </section>
);
