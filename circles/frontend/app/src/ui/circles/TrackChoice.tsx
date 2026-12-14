/** The choice between a circle survey's two ways of answering. */

import { For, type Component } from "solid-js";

import type { Track } from "~/domain/circle";
import { t } from "~/i18n";
import kit from "~/ui/kit.module.css";
import css from "./circles.module.css";

const TRACKS = [
  {
    track: "categories",
    label: "survey.circleTrackCategories",
    hint: "survey.circleTrackCategoriesHint",
  },
  {
    track: "total",
    label: "survey.circleTrackTotal",
    hint: "survey.circleTrackTotalHint",
  },
] as const;

export const TrackChoice: Component<{
  track: Track | null;
  onPick: (track: Track) => void;
}> = (props) => (
  <section class={css.section}>
    <h2 class={css.heading} id="circle-track">
      {t("survey.circleTrackPrompt")}
    </h2>
    <div role="group" aria-labelledby="circle-track" class={css.tracks}>
      <For each={TRACKS}>
        {(option) => (
          <button
            type="button"
            aria-pressed={props.track === option.track}
            class={`${kit.button} ${css.trackButton}`}
            classList={{ [kit.primary]: props.track === option.track }}
            onClick={() => props.onPick(option.track)}
          >
            <span class={css.trackLabel}>{t(option.label)}</span>
            <span class={css.trackHint}>{t(option.hint)}</span>
          </button>
        )}
      </For>
    </div>
  </section>
);
