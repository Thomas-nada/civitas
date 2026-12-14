/** One circle as an SVG ring, its total optionally written in the middle. */

import { For, Show, type Component } from "solid-js";

import { PALETTE_SIZE, shareOf, type Circle } from "~/domain/circle";
import { RING_WEIGHT, arcPath, segmentsOf } from "~/domain/donut";
import { t, n } from "~/i18n";
import css from "./circles.module.css";

export function sliceColor(option: number): string {
  return option < PALETTE_SIZE
    ? `var(--circle-${option + 1})`
    : "var(--circle-other)";
}

/** An amount as the survey states it: millions of ada. */
export const amount = (value: number): string =>
  t("survey.circleAmount", { n: n(value) });

/** A slice's share of its circle, to at most two decimals. */
export const share = (value: number, total: number): string =>
  n(shareOf(value, total), { style: "percent", maximumFractionDigits: 2 });

const C = 100;

export const Donut: Component<{
  circle: Circle | null;
  /** Accessible name: whose circle this is. */
  label: string;
  /** Radius as a fraction of the box, so circles can be sized by total. */
  scale?: number;
  /** Write the total in the middle. */
  centre?: boolean;
}> = (props) => {
  const r = () => 70 * (props.scale ?? 1);
  const weight = () => r() * RING_WEIGHT;
  const title = (option: number): string => {
    const circle = props.circle!;
    const s = circle.slices.find((x) => x.option === option)!;
    return `${s.label}: ${amount(s.value)} · ${share(s.value, circle.total)}`;
  };
  return (
    <svg viewBox="0 0 200 200" role="img" aria-label={props.label}>
      <circle cx={C} cy={C} r={r()} stroke-width={weight()} class={css.track} />
      <Show when={props.circle}>
        {(circle) => (
          <Show
            when={circle().slices.length > 0}
            fallback={
              <circle
                cx={C}
                cy={C}
                r={r()}
                stroke-width={weight()}
                class={css.ring}
                stroke="var(--circle-other)"
              >
                <title>{amount(circle().total)}</title>
              </circle>
            }
          >
            <For each={segmentsOf(circle().slices)}>
              {(s) => (
                <Show
                  when={s.end - s.start < Math.PI * 2}
                  fallback={
                    <circle
                      cx={C}
                      cy={C}
                      r={r()}
                      stroke-width={weight()}
                      class={css.ring}
                      stroke={sliceColor(s.option)}
                    >
                      <title>{title(s.option)}</title>
                    </circle>
                  }
                >
                  <path
                    d={arcPath(C, C, r(), s)}
                    stroke-width={weight()}
                    class={css.ring}
                    stroke={sliceColor(s.option)}
                  >
                    <title>{title(s.option)}</title>
                  </path>
                </Show>
              )}
            </For>
          </Show>
        )}
      </Show>
      <Show when={props.centre}>
        <text x={C} y="97" class={css.centreTotal}>
          {props.circle ? amount(props.circle.total) : "—"}
        </text>
        <text x={C} y="116" class={css.centreCaption}>
          {t("survey.circleCaption")}
        </text>
      </Show>
    </svg>
  );
};
