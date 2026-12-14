/**
 * Circles other sites have collected from posts, read into one shape. Each
 * parser takes what its site publishes and trusts none of it: a record that
 * does not fit is left out, a file that does not fit throws. Imports nothing,
 * so the dev server can parse outside the app bundle.
 */

export interface ExternalSlice {
  /** The site's own canonical name for the category; null when it has none. */
  readonly domain: string | null;
  /** The category as the author worded it. */
  readonly label: string;
  /** Millions of ada. */
  readonly value: number;
}

export interface ExternalCircle {
  readonly author: string;
  /** The post the figures were taken from. */
  readonly postUrl: string | null;
  /** The stated total in millions of ada; null when only a split was given. */
  readonly total: number | null;
  readonly slices: readonly ExternalSlice[];
}

export interface ExternalSource {
  /** The site, as a host and path a reader recognises. */
  readonly name: string;
  readonly url: string;
  readonly circles: readonly ExternalCircle[];
}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null;
const text = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 ? v : null;
const amount = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A circle is worth showing once it states any positive figure. */
const drawable = (c: ExternalCircle): boolean =>
  (c.total ?? 0) > 0 || c.slices.some((s) => s.value > 0);

/** `data/circles.json` of Cerkoryn/drep-circles: amounts in ada. */
export function parseDrepCircles(json: unknown): ExternalCircle[] {
  if (!isObject(json) || !Array.isArray(json.circles))
    throw new Error("drep-circles: no circles array");
  const names = new Map<string, string>();
  for (const d of list(json.domains))
    if (isObject(d) && text(d.key) && text(d.name))
      names.set(d.key as string, d.name as string);
  const millions = (v: unknown): number | null => {
    const ada = amount(v);
    return ada === null ? null : ada / 1_000_000;
  };
  return json.circles.flatMap((c): ExternalCircle[] => {
    if (!isObject(c)) return [];
    const author = text(c.name);
    if (!author) return [];
    const slices = list(c.allocations).flatMap((a): ExternalSlice[] => {
      if (!isObject(a)) return [];
      const value = millions(a.ada);
      const label = text(a.label);
      if (value === null || !label) return [];
      const keys = list(a.domains);
      const domain =
        keys.length === 1 ? (names.get(String(keys[0])) ?? null) : null;
      return [{ domain, label, value }];
    });
    const circle = {
      author,
      postUrl: text(c.post_url),
      total: millions(c.proposed_ncl_ada),
      slices,
    };
    return drawable(circle) ? [circle] : [];
  });
}

/**
 * The page of cardano-circles.com: records in its `budget-data` script, in
 * millions of ada, and category names in the palette table of its code.
 */
export function parseCardanoCircles(html: string): ExternalCircle[] {
  const data =
    /<script id="budget-data" type="application\/json">([\s\S]*?)<\/script>/.exec(
      html,
    )?.[1];
  if (!data) throw new Error("cardano-circles: no budget-data script");
  const records: unknown = JSON.parse(data);
  if (!Array.isArray(records))
    throw new Error("cardano-circles: budget-data is not a list");
  const names = new Map<string, string>();
  for (const m of html.matchAll(/(\w+):\s*\['([^']+)',\s*'#[0-9a-fA-F]{6}'\]/g))
    names.set(m[1]!, m[2]!);
  return records.flatMap((c): ExternalCircle[] => {
    if (!isObject(c)) return [];
    const author = text(c.author);
    if (!author) return [];
    const slices = list(c.rows).flatMap((row): ExternalSlice[] => {
      if (!Array.isArray(row)) return [];
      const value = amount(row[1]);
      const domain = names.get(String(row[0])) ?? null;
      const label = text(row[2]) ?? domain;
      return value === null || !label ? [] : [{ domain, label, value }];
    });
    const handle = text(c.handle);
    const post = text(c.post);
    const circle = {
      author,
      postUrl: handle && post ? `https://x.com/${handle}/status/${post}` : null,
      total: amount(c.total),
      slices,
    };
    return drawable(circle) ? [circle] : [];
  });
}
