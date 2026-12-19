/**
 * Circles other sites have collected from posts, read into one shape. Each
 * parser takes what its site publishes and trusts none of it: a figure that
 * does not fit is left out, a file that does not fit throws. An author who
 * posted no figures is still a record, with no slices and no total. Imports nothing,
 * so a server can parse outside the app bundle.
 */

export interface ExternalSlice {
  /** The site's own canonical name for the category; null when it has none. */
  readonly domain: string | null;
  /** The category as the author worded it. */
  readonly label: string;
  /** Millions of ada. */
  readonly value: number;
}

/**
 * Intersect's circle is the proposal the others answer, not an answer to it:
 * shown like the rest, left out of anything that averages opinions.
 */
export const isBaseline = (circle: ExternalCircle): boolean =>
  circle.author === "Intersect";

export interface ExternalCircle {
  readonly author: string;
  /** The post the figures were taken from. */
  readonly postUrl: string | null;
  /** The stated total in millions of ada; null when only a split was given. */
  readonly total: number | null;
  readonly slices: readonly ExternalSlice[];
  /** The DRep the site says the author is, as a `drep1…` id; null when it names none. */
  readonly drepId: string | null;
  /** The day the figures were posted, `YYYY-MM-DD`; null when the site gives none. */
  readonly postedOn: string | null;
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
const drepId = (v: unknown): string | null =>
  typeof v === "string" && /^drep1[0-9a-z]{50,60}$/.test(v) ? v : null;
const day = (v: unknown): string | null =>
  typeof v === "string" ? (/^\d{4}-\d{2}-\d{2}/.exec(v)?.[0] ?? null) : null;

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
    return [
      {
        author,
        postUrl: text(c.post_url),
        total: millions(c.proposed_ncl_ada),
        slices,
        drepId: drepId(c.drep_id),
        postedOn: day(c.posted_at),
      },
    ];
  });
}

/**
 * The page of cardano-circles.com: records in its `budget-data` script, in
 * millions of ada, category names in the palette table of its code, and the
 * DReps among the authors in its `drep-data` script, by lowercased X handle.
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
  const dreps = ((): Json => {
    const found =
      /<script id="drep-data" type="application\/json">([\s\S]*?)<\/script>/.exec(
        html,
      )?.[1];
    const parsed: unknown = found ? JSON.parse(found) : null;
    return isObject(parsed) && isObject(parsed.dreps) ? parsed.dreps : {};
  })();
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
    const drep = handle ? dreps[handle.toLowerCase()] : null;
    return [
      {
        author,
        postUrl:
          handle && post ? `https://x.com/${handle}/status/${post}` : null,
        total: amount(c.total),
        slices,
        drepId: isObject(drep) ? drepId(drep.id) : null,
        postedOn: day(c.date),
      },
    ];
  });
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** The text of an HTML fragment: tags dropped, entities read. */
const plain = (html: string): string =>
  html
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (whole, dec, hex, name) =>
      dec
        ? String.fromCodePoint(Number(dec))
        : hex
          ? String.fromCodePoint(parseInt(hex, 16))
          : (ENTITIES[name as string] ?? whole),
    )
    .replace(/\s+/g, " ")
    .trim();

/** A figure as drep.forum writes it, in millions of ada: `96.25M`, `1.2B`, `0`. */
function forumAmount(written: string): number | null {
  const m = /^([\d.]+)\s*([MB])?$/.exec(written.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || (n !== 0 && !m[2])) return null;
  return m[2] === "B" ? n * 1000 : n;
}

const FORUM = "https://drep.forum";

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

/** A date as drep.forum writes it, `December 14, 2026`, as `YYYY-MM-DD`. */
function forumDay(written: string): string | null {
  const m = /^(\w+) (\d{1,2}), (\d{4})$/.exec(written);
  const month = m ? MONTHS.indexOf(m[1]!.toLowerCase()) : -1;
  return m && month >= 0
    ? `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[2]!.padStart(2, "0")}`
    : null;
}

/** The circle pages the index page of drep.forum's budget circles links to. */
export function drepForumPages(html: string): string[] {
  const slugs = [...html.matchAll(/href="\/budget-circles\/([a-z0-9-]+)"/g)]
    .map((m) => m[1]!)
    .filter((slug) => slug !== "draw");
  return [...new Set(slugs)].map((slug) => `${FORUM}/budget-circles/${slug}`);
}

/**
 * One circle's page on drep.forum, as the site renders it for readers without
 * scripts: the author in the heading, a `Total:` line, the day it was saved
 * or posted, a link to the author's DRep page, and a list of
 * `Category: amount (proposal …)`. Null when the page is not a circle's.
 */
export function parseDrepForumCircle(
  html: string,
  pageUrl: string,
): ExternalCircle | null {
  const main = /<main>([\s\S]*?)<\/main>/.exec(html)?.[1];
  const heading = main && /<h1>([\s\S]*?)<\/h1>/.exec(main)?.[1];
  const author =
    heading && /^(.+): 2027 budget circle$/.exec(plain(heading))?.[1];
  if (!main || !author) return null;
  const words = plain(main);
  const total = /Total:\s*([\d.]+\s*[MB]?)\s+ada/.exec(words)?.[1];
  const dated = /(?:Saved|post on X of) (\w+ \d{1,2}, \d{4})/.exec(words)?.[1];
  const slices = [...main.matchAll(/<li>([\s\S]*?)<\/li>/g)].flatMap(
    (m): ExternalSlice[] => {
      const row = /^(.+): ([\d.]+\s*[MB]?) \(proposal /.exec(plain(m[1]!));
      const value = row && forumAmount(row[2]!);
      return row && value !== null && value !== undefined
        ? [{ domain: row[1]!, label: row[1]!, value }]
        : [];
    },
  );
  return {
    author,
    postUrl:
      /href="(https:\/\/(?:x|twitter)\.com\/[^"]+)"/.exec(main)?.[1] ?? pageUrl,
    total: total ? forumAmount(total) : null,
    slices,
    drepId: drepId(/href="\/drep\/([0-9a-z]+)"/.exec(main)?.[1]),
    postedOn: dated ? forumDay(dated) : null,
  };
}
