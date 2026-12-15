/**
 * The link a shared circle travels as, and what a crawler finds behind it: a
 * page of preview tags and the circle as a card. A link names only amounts,
 * so the card is drawn without the chain; the option names beside it are the
 * caller's to supply.
 */

import {
  RING_WEIGHT,
  arcPath,
  largestFirst,
  segmentsOf,
} from "../src/domain/donut.ts";

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;

/** Bounds on what a link may ask to be drawn. */
const MAX_SLICES = 24;
const MAX_AMOUNT = 1_000_000_000;

/** Rows of figures that fit beside the ring; smaller amounts go unlisted. */
const MAX_ROWS = 9;
const MAX_LABEL = 34;

export interface CardPalette {
  readonly surface: string;
  /** The ring where no segment covers it. */
  readonly track: string;
  readonly ink: string;
  readonly muted: string;
  /** Segment colours in option order. */
  readonly slices: readonly string[];
  /** The colour of options beyond the palette, and of a bare total. */
  readonly other: string;
}

export interface CardWords {
  /** Suffix of every amount. */
  readonly unit: string;
  /** Under the total, in the middle of the ring. */
  readonly caption: string;
  /** Option names by option index; a missing one leaves its row unnamed. */
  readonly labels: readonly string[];
}

/** The amounts a share link carries: `v=150.120.0.20`, or `t=300` for a bare total. */
export function parseAmounts(query: URLSearchParams): number[] | null {
  const raw = query.get("v") ?? query.get("t");
  if (raw === null || !/^\d{1,10}(\.\d{1,10})*$/.test(raw)) return null;
  const amounts = raw.split(".").map(Number);
  if (query.get("v") === null && amounts.length !== 1) return null;
  if (amounts.length > MAX_SLICES) return null;
  if (amounts.some((a) => a > MAX_AMOUNT)) return null;
  return amounts.some((a) => a > 0) ? amounts : null;
}

/**
 * The card as SVG: the ring the app draws with the total in its middle and,
 * unless the total is bare, each amount and its share beside it.
 */
export function cardSvg(
  amounts: readonly number[],
  bare: boolean,
  words: CardWords,
  palette: CardPalette,
): string {
  const total = amounts.reduce((a, b) => a + b, 0);
  const rows = bare
    ? []
    : amounts
        .map((value, option) => ({ option, value }))
        .sort(largestFirst)
        .slice(0, MAX_ROWS);
  const color = (option: number): string =>
    palette.slices[option] ?? palette.other;
  const cx = rows.length > 0 ? 255 : CARD_WIDTH / 2;
  const cy = CARD_HEIGHT / 2;
  const r = 170;
  const stroke = `fill="none" stroke-width="${(r * RING_WEIGHT).toFixed(1)}"`;
  const ring = (c: string): string =>
    `<circle cx="${cx}" cy="${cy}" r="${r}" ${stroke} stroke="${c}"/>`;
  const segments = bare
    ? [ring(palette.other)]
    : segmentsOf(rows).map((s) =>
        s.end - s.start < Math.PI * 2
          ? `<path d="${arcPath(cx, cy, r, s)}" ${stroke} stroke="${color(s.of.option)}"/>`
          : ring(color(s.of.option)),
      );
  const pitch = Math.min(62, 520 / Math.max(rows.length, 1));
  const top = cy - ((rows.length - 1) * pitch) / 2;
  const legend = rows.map(({ option, value }, i) => {
    const y = top + i * pitch;
    const name = words.labels[option] ?? "";
    const label =
      name.length > MAX_LABEL ? `${name.slice(0, MAX_LABEL - 1)}…` : name;
    const share = `${Number(((value / total) * 100).toFixed(2))}%`;
    return (
      `<circle cx="500" cy="${y}" r="9" fill="${color(option)}"/>` +
      `<text x="526" y="${y + 8}" font-size="21" fill="${palette.ink}">${escape(label)}</text>` +
      `<text x="1150" y="${y + 8}" font-size="21" font-weight="600" text-anchor="end" fill="${palette.ink}">${value}${escape(words.unit)} · ${share}</text>`
    );
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" font-family="${FONT}">` +
    `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${palette.surface}"/>` +
    ring(palette.track) +
    segments.join("") +
    `<text x="${cx}" y="${cy + 12}" font-size="64" font-weight="700" font-family="${DISPLAY}" text-anchor="middle" fill="${palette.ink}">${total}${escape(words.unit)}</text>` +
    `<text x="${cx}" y="${cy + 52}" font-size="20" letter-spacing="4" text-anchor="middle" fill="${palette.muted}">${escape(words.caption)}</text>` +
    legend.join("") +
    `</svg>`
  );
}

/**
 * The card the site itself is previewed under: the ring as an emblem, in equal
 * parts so it reads as no one's allocation, beside the site's words.
 */
export function siteCardSvg(
  words: { readonly heading: string; readonly lines: readonly string[] },
  slices: number,
  palette: CardPalette,
): string {
  const cx = 255;
  const cy = CARD_HEIGHT / 2;
  const r = 170;
  const stroke = `fill="none" stroke-width="${(r * RING_WEIGHT).toFixed(1)}"`;
  const parts = Array.from({ length: slices }, (_, option) => ({
    option,
    value: 1,
  }));
  const ring = segmentsOf(parts).map(
    (s) =>
      `<path d="${arcPath(cx, cy, r, s)}" ${stroke} stroke="${palette.slices[s.of.option] ?? palette.other}"/>`,
  );
  const lines = words.lines.map(
    (line, i) =>
      `<text x="500" y="${cy + 30 + i * 44}" font-size="27" fill="${palette.muted}">${escape(line)}</text>`,
  );
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" font-family="${FONT}">` +
    `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${palette.surface}"/>` +
    ring.join("") +
    `<text x="500" y="${cy - 40}" font-size="52" font-weight="700" font-family="${DISPLAY}" fill="${palette.ink}">${escape(words.heading)}</text>` +
    lines.join("") +
    `</svg>`
  );
}

/** The families the card is set in; whoever rasterizes it supplies them. */
const FONT = "IBM Plex Mono";
const DISPLAY = "Orbitron";

const escape = (text: string): string =>
  text.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!,
  );

/** The tags a crawler reads a link's preview from. */
export function previewTags(p: {
  title: string;
  description: string;
  imageUrl: string;
}): string {
  const [title, description, image] = [p.title, p.description, p.imageUrl].map(
    escape,
  );
  return `<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:image" content="${image}">
<meta property="og:image:width" content="${CARD_WIDTH}">
<meta property="og:image:height" content="${CARD_HEIGHT}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${description}">
<meta name="twitter:image" content="${image}">`;
}

/** What the site itself is previewed under, and what its card says. */
export const SITE_CARD = {
  title: "2027 NCL circles, in one place",
  description:
    "Circles from the known tools and a live on-chain survey, combined. DReps: draw yours.",
  heading: "2027 NCL circles",
  lines: [
    "Every circle from the known tools",
    "and a live on-chain survey,",
    "combined in one place.",
  ],
};

/**
 * The page behind a share link: preview tags for the crawler that fetches it,
 * and a redirect to the survey for the person who follows it.
 */
export function sharePage(p: {
  title: string;
  description: string;
  imageUrl: string;
  /** Where a person following the link lands: the circle's own page. */
  circleUrl: string;
}): string {
  const [title, circle] = [p.title, p.circleUrl].map(escape);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
${previewTags(p)}
<meta http-equiv="refresh" content="0; url=${circle}">
</head>
<body><a href="${circle}">${title}</a></body>
</html>
`;
}
