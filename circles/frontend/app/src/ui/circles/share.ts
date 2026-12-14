/** The post a circle is shared as: a few words and its share link. */

import { appUrl } from "~/config";
import type { Circle } from "~/domain/circle";

/**
 * The link whose preview shows the circle and which leads on to the survey.
 * It carries the amounts by option index, zeros included, so colours hold.
 */
export function shareUrl(circle: Circle, keyStr: string): string {
  const base = appUrl(`/share/${encodeURIComponent(keyStr)}`);
  if (circle.slices.length === 0) return `${base}?t=${circle.total}`;
  const amounts: number[] = [];
  for (const s of circle.slices) amounts[s.option] = s.value;
  return `${base}?v=${Array.from(amounts, (a) => a ?? 0).join(".")}`;
}

export function postHref(text: string, url: string): string {
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
}
