/**
 * The way out of a circle survey's preferred answer, amounts per category,
 * to its lesser one, a bare total, and the way back.
 */

import type { Component } from "solid-js";

import type { Track } from "~/domain/circle";
import { t } from "~/i18n";
import kit from "~/ui/kit.module.css";
import css from "./circles.module.css";

export const TrackChoice: Component<{
  track: Track;
  onPick: (track: Track) => void;
}> = (props) => {
  const total = () => props.track === "total";
  return (
    <p class={css.trackSwitch}>
      {total()
        ? t("survey.circleTrackTotalNote")
        : t("survey.circleTrackCategoriesNote")}{" "}
      <button
        type="button"
        class={`${kit.link} ${css.trackLink}`}
        onClick={() => props.onPick(total() ? "categories" : "total")}
      >
        {total()
          ? t("survey.circleTrackToCategories")
          : t("survey.circleTrackToTotal")}
      </button>
    </p>
  );
};
