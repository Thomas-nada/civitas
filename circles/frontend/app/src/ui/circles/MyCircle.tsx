/** The circle the answers being drafted draw, above its figures. */

import { Show, type Component } from "solid-js";

import type { Circle } from "~/domain/circle";
import { t } from "~/i18n";
import css from "./circles.module.css";
import { CircleFigure } from "./Figure";
import { ShareButton } from "./ShareButton";

export const MyCircle: Component<{
  circle: Circle | null;
  keyStr: string;
}> = (props) => (
  <section class={css.mine} aria-label={t("survey.circleMine")}>
    <h2 class={css.heading}>{t("survey.circleMine")}</h2>
    <CircleFigure circle={props.circle} label={t("survey.circleMine")} />
    <Show
      when={props.circle}
      fallback={<p class={css.status}>{t("survey.circleMineEmpty")}</p>}
    >
      {(circle) => (
        <ShareButton
          circle={circle()}
          keyStr={props.keyStr}
          text={t("survey.circlePost")}
          label={t("survey.circleShareMine")}
        />
      )}
    </Show>
  </section>
);
