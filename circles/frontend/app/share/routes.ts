/**
 * The addresses the app needs a server for, as plain Node handlers so
 * the Vite servers and a host site's own server answer them alike:
 * `<base>/share/<survey key>?v=…` is a share link's preview page, which
 * sends a person on to that circle's page in the app,
 * `<base>/share/<survey key>.png?v=…` its image,
 * `<base>/card.png` the image the site itself is previewed under,
 * `<base>/external-circles.json` the circles other sites have collected,
 * fetched here because not all of them allow a cross-origin read,
 * `<base>/drep-power.json?ids=…` the voting power of the DReps among their
 * authors, which Koios does not let a browser read without a token, and
 * `POST <base>/pin-rationale` hosts a respondent's rationale on IPFS under
 * the host's own account.
 *
 * Erasable TypeScript only: a host runs this file with Node's type stripping,
 * unbundled.
 */

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inflateSync } from "node:zlib";
import { Resvg } from "@resvg/resvg-js";

import {
  drepForumPages,
  parseCardanoCircles,
  parseDrepCircles,
  parseDrepForumCircle,
  type ExternalCircle,
  type ExternalSource,
} from "../src/domain/externalCircles.ts";
import {
  RATIONALE_MAX,
  rationaleDocument,
} from "../src/domain/rationaleDoc.ts";
import {
  SITE_CARD,
  cardSvg,
  parseAmounts,
  sharePage,
  siteCardSvg,
  type CardPalette,
} from "./card.ts";

export interface RouteOptions {
  /** The serving backend the option names are read from, if any. */
  readonly backend: string | undefined;
  /** Where the app is mounted, without a trailing slash: empty at the root. */
  readonly base: string;
  /**
   * The host's own Blockfrost IPFS project id. With it the host pins
   * respondents' rationales for them; without it that route answers 503.
   */
  readonly ipfsKey: string | undefined;
}

/** The words a shared circle is previewed under. */
const TITLE = "My NCL Circle";
const DESCRIPTION = "Draw yours: answer the survey.";
/** Amounts are millions of ada. */
const UNIT = "M";
const CAPTION = "ADA NCL";

/** The circle colours on the dark card, read from the app's token sheet. */
function palette(): CardPalette {
  const css = readFileSync(
    new URL("../src/ui/tokens.css", import.meta.url),
    "utf8",
  );
  const token = (name: string): string => {
    const hex = new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`).exec(css)?.[1];
    if (!hex) throw new Error(`--${name} is not a colour in tokens.css`);
    return hex;
  };
  return {
    surface: token("d-card"),
    track: token("d-line"),
    ink: token("d-ink"),
    muted: token("d-muted"),
    slices: [1, 2, 3, 4, 5, 6, 7].map((n) => token(`circle-${n}`)),
    other: token("circle-other"),
  };
}

/** A WOFF 1 font as the sfnt it wraps, which is all the rasterizer reads. */
function sfntOf(woff: Buffer): Buffer {
  const count = woff.readUInt16BE(12);
  const tables = Array.from({ length: count }, (_, i) => {
    const at = 44 + i * 20;
    const length = woff.readUInt32BE(at + 12);
    const packed = woff.subarray(
      woff.readUInt32BE(at + 4),
      woff.readUInt32BE(at + 4) + woff.readUInt32BE(at + 8),
    );
    return {
      tag: woff.readUInt32BE(at),
      checksum: woff.readUInt32BE(at + 16),
      data: packed.length < length ? inflateSync(packed) : packed,
    };
  });
  let size = 12 + count * 16;
  const offsets = tables.map((t) => {
    const at = size;
    size += (t.data.length + 3) & ~3;
    return at;
  });
  const out = Buffer.alloc(size);
  const power = 2 ** Math.floor(Math.log2(count));
  out.writeUInt32BE(woff.readUInt32BE(4), 0);
  out.writeUInt16BE(count, 4);
  out.writeUInt16BE(power * 16, 6);
  out.writeUInt16BE(Math.log2(power), 8);
  out.writeUInt16BE((count - power) * 16, 10);
  tables.forEach((t, i) => {
    const at = 12 + i * 16;
    out.writeUInt32BE(t.tag, at);
    out.writeUInt32BE(t.checksum, at + 4);
    out.writeUInt32BE(offsets[i]!, at + 8);
    out.writeUInt32BE(t.data.length, at + 12);
    t.data.copy(out, offsets[i]!);
  });
  return out;
}

/**
 * The card's fonts as files the rasterizer can open, written once: the app's
 * own font packages ship WOFF, so no host needs fonts installed.
 */
let fonts: string[] | undefined;
function fontFiles(): string[] {
  if (fonts) return fonts;
  const require = createRequire(import.meta.url);
  const dir = mkdtempSync(join(tmpdir(), "circle-fonts-"));
  fonts = [
    ["@fontsource/orbitron", "orbitron-latin-700-normal.woff"],
    ["@fontsource/ibm-plex-mono", "ibm-plex-mono-latin-400-normal.woff"],
    ["@fontsource/ibm-plex-mono", "ibm-plex-mono-latin-600-normal.woff"],
  ].map(([pkg, file], i) => {
    const woff = join(
      dirname(require.resolve(`${pkg}/package.json`)),
      "files",
      file!,
    );
    const ttf = join(dir, `${i}.ttf`);
    writeFileSync(ttf, sfntOf(readFileSync(woff)));
    return ttf;
  });
  return fonts;
}

interface Question {
  readonly type: string;
  readonly scale?: { readonly type: string };
  readonly options?: { readonly labels?: readonly string[] };
}

/**
 * The option names of a survey's amounts question, asked of the backend. A
 * card is still worth drawing without them, so every failure is an empty list.
 */
async function labelsOf(
  backend: string | undefined,
  key: string,
): Promise<readonly string[]> {
  if (!backend) return [];
  try {
    const res = await fetch(`${backend}/api/surveys/${key.replace(":", "/")}`, {
      signal: AbortSignal.timeout(4000),
    });
    const bundle = (await res.json()) as {
      survey?: { definition?: { questions?: readonly Question[] } };
    };
    const amounts = bundle.survey?.definition?.questions?.find(
      (q) => q.type === "rating" && q.scale?.type === "numeric",
    );
    return amounts?.options?.labels ?? [];
  } catch {
    return [];
  }
}

/** Answers with `svg` drawn as a PNG in the card's own fonts. */
function sendPng(res: ServerResponse, svg: string): void {
  const png = new Resvg(svg, {
    font: { loadSystemFonts: false, fontFiles: fontFiles() },
  })
    .render()
    .asPng();
  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.end(png);
}

/** The address the request came in on, as the outside world wrote it. */
function origin(req: IncomingMessage): string {
  const first = (h: string | string[] | undefined): string | undefined =>
    (Array.isArray(h) ? h[0] : h)?.split(",")[0]?.trim();
  const proto = first(req.headers["x-forwarded-proto"]) ?? "http";
  const host = first(req.headers["x-forwarded-host"]) ?? req.headers.host;
  return `${proto}://${host}`;
}

async function share(
  opts: RouteOptions,
  url: URL,
  rest: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const image = rest.endsWith(".png");
  const key = decodeURIComponent(
    rest.slice(0, image ? -".png".length : undefined),
  );
  const amounts = parseAmounts(url.searchParams);
  if (!amounts || !/^[0-9a-f]{64}:\d{1,5}$/.test(key)) {
    res.statusCode = 404;
    res.end("Not found");
    return;
  }
  if (image) {
    sendPng(
      res,
      cardSvg(
        amounts,
        !url.searchParams.has("v"),
        {
          unit: UNIT,
          caption: CAPTION,
          labels: await labelsOf(opts.backend, key),
        },
        palette(),
      ),
    );
    return;
  }
  const site = `${origin(req)}${opts.base}`;
  const path = encodeURIComponent(key);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(
    sharePage({
      title: TITLE,
      description: DESCRIPTION,
      imageUrl: `${site}/share/${path}.png${url.search}`,
      circleUrl: `${site}/survey/${path}/circle${url.search}`,
    }),
  );
}

interface Site {
  readonly name: string;
  readonly url: string;
  /** Fetches what the site publishes and reads its circles out of it. */
  readonly read: () => Promise<ExternalCircle[]>;
}

async function get(url: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

/** drep.forum has a page per circle; this many are read, newest first. */
const FORUM_PAGES = 60;

const SITES: readonly Site[] = [
  {
    name: "cerkoryn.github.io/drep-circles",
    url: "https://cerkoryn.github.io/drep-circles/",
    read: async () =>
      parseDrepCircles(
        JSON.parse(
          await get(
            "https://raw.githubusercontent.com/Cerkoryn/drep-circles/main/data/circles.json",
          ),
        ),
      ),
  },
  {
    name: "cardano-circles.com",
    url: "https://cardano-circles.com/",
    read: async () =>
      parseCardanoCircles(await get("https://cardano-circles.com/")),
  },
  {
    name: "drep.forum/budget-circles",
    url: "https://drep.forum/budget-circles",
    read: async () => {
      const pages = drepForumPages(
        await get("https://drep.forum/budget-circles"),
      ).slice(0, FORUM_PAGES);
      const circles = await Promise.all(
        pages.map(async (page) => parseDrepForumCircle(await get(page), page)),
      );
      return circles.filter((c) => c !== null);
    },
  },
];

/** How long a fetched collection is served before it is fetched again. */
const FRESH_MS = 10 * 60 * 1000;

/** The last good read of each site, kept when a later read fails. */
const kept = new Map<string, { at: number; circles: ExternalCircle[] }>();

async function read(site: Site): Promise<ExternalSource | null> {
  const last = kept.get(site.name);
  if (!last || Date.now() - last.at > FRESH_MS) {
    try {
      kept.set(site.name, { at: Date.now(), circles: await site.read() });
    } catch (err) {
      console.warn(`[external circles] ${site.name}: ${String(err)}`);
    }
  }
  const circles = kept.get(site.name)?.circles;
  return circles ? { name: site.name, url: site.url, circles } : null;
}

async function external(res: ServerResponse): Promise<void> {
  const sources = (await Promise.all(SITES.map(read))).filter((s) => s);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.end(JSON.stringify(sources));
}

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
};

/** A request body as text, or null once it is longer than `max` bytes. */
async function bodyOf(
  req: IncomingMessage,
  max: number,
): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The circle sites name mainnet DReps. */
const KOIOS = "https://api.koios.rest/api/v1";
/** More DReps than a page of circles names; the rest of a longer list is not looked up. */
const POWER_IDS = 300;
const POWER_KEPT = 5000;

/** Each DRep's voting power in millions of ada, 0 for one that is not active. */
const power = new Map<string, { at: number; ada: number }>();

/** `{ [drep id]: millions of ada }` for the active DReps among `ids`. */
async function drepPower(url: URL, res: ServerResponse): Promise<void> {
  const ids = [
    ...new Set(
      (url.searchParams.get("ids") ?? "")
        .split(",")
        .filter((id) => /^drep1[0-9a-z]{50,60}$/.test(id)),
    ),
  ].slice(0, POWER_IDS);
  const now = Date.now();
  const stale = ids.filter((id) => now - (power.get(id)?.at ?? 0) > FRESH_MS);
  if (stale.length > 0) {
    try {
      const got = await fetch(`${KOIOS}/drep_info`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _drep_ids: stale }),
        signal: AbortSignal.timeout(8000),
      });
      if (!got.ok) throw new Error(`HTTP ${got.status}`);
      const rows = (await got.json()) as {
        drep_id?: unknown;
        drep_status?: unknown;
        active?: unknown;
        amount?: unknown;
      }[];
      if (power.size > POWER_KEPT) power.clear();
      for (const id of stale) power.set(id, { at: now, ada: 0 });
      for (const row of rows) {
        const ada = Number(row.amount) / 1e12;
        if (
          typeof row.drep_id === "string" &&
          row.drep_status === "registered" &&
          row.active === true &&
          Number.isFinite(ada)
        )
          power.set(row.drep_id, { at: now, ada });
      }
    } catch (err) {
      console.warn(`[drep power] ${String(err)}`);
    }
  }
  json(
    res,
    200,
    Object.fromEntries(
      ids.flatMap((id) => {
        const ada = power.get(id)?.ada ?? 0;
        return ada > 0 ? [[id, ada]] : [];
      }),
    ),
  );
}

/**
 * Pinning spends the host's storage on anyone's words, so it is rationed:
 * this many pins per address in the window, and this many in all per day.
 */
const PINS_PER_ADDRESS = 6;
const PIN_WINDOW_MS = 10 * 60 * 1000;
const PINS_PER_DAY = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

const pinsBy = new Map<string, number[]>();
let pinsToday: number[] = [];

function mayPin(address: string): boolean {
  const now = Date.now();
  pinsToday = pinsToday.filter((at) => now - at < DAY_MS);
  const mine = (pinsBy.get(address) ?? []).filter(
    (at) => now - at < PIN_WINDOW_MS,
  );
  if (pinsToday.length >= PINS_PER_DAY || mine.length >= PINS_PER_ADDRESS) {
    pinsBy.set(address, mine);
    return false;
  }
  pinsToday.push(now);
  pinsBy.set(address, [...mine, now]);
  return true;
}

const BLOCKFROST_IPFS = "https://ipfs.blockfrost.io/api/v0/ipfs";

/** Adds and pins `text` on Blockfrost IPFS, and returns its content id. */
async function pin(projectId: string, text: string): Promise<string> {
  const form = new FormData();
  form.append(
    "file",
    new Blob([text], { type: "application/json" }),
    "rationale.json",
  );
  const headers = { project_id: projectId };
  const signal = (): AbortSignal => AbortSignal.timeout(30_000);
  const added = await fetch(`${BLOCKFROST_IPFS}/add`, {
    method: "POST",
    headers,
    body: form,
    signal: signal(),
  });
  if (!added.ok) throw new Error(`add HTTP ${added.status}`);
  const cid = ((await added.json()) as { ipfs_hash?: unknown }).ipfs_hash;
  if (typeof cid !== "string") throw new Error("no ipfs_hash");
  // An added object that is not pinned is collected after a while.
  const pinned = await fetch(`${BLOCKFROST_IPFS}/pin/add/${cid}`, {
    method: "POST",
    headers,
    signal: signal(),
  });
  if (!pinned.ok) throw new Error(`pin HTTP ${pinned.status}`);
  return cid;
}

/**
 * Hosts a rationale: `{ specVersion, comment }` in, `{ uri }` out. The server
 * builds the document itself, so the route pins nothing but rationales; the
 * browser builds the same text to hash it.
 */
async function pinRationale(
  opts: RouteOptions,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return json(res, 405, { error: "POST only." });
  }
  if (!opts.ipfsKey)
    return json(res, 503, { error: "This site does not host rationales." });
  // A page on another site cannot spend this one's storage.
  const from = req.headers.origin;
  if (from && from !== origin(req))
    return json(res, 403, { error: "Not from this site." });
  // Room for the longest rationale with every character escaped.
  const text = await bodyOf(req, 256 * 1024);
  const sent = ((): { specVersion?: unknown; comment?: unknown } => {
    try {
      const parsed: unknown = text === null ? null : JSON.parse(text);
      return typeof parsed === "object" && parsed !== null ? parsed : {};
    } catch {
      return {};
    }
  })();
  const comment = typeof sent.comment === "string" ? sent.comment.trim() : "";
  const specVersion = sent.specVersion;
  if (
    comment === "" ||
    comment.length > RATIONALE_MAX ||
    typeof specVersion !== "number" ||
    !Number.isInteger(specVersion) ||
    specVersion < 0 ||
    specVersion > 1000
  )
    return json(res, 400, {
      error: `A rationale is 1 to ${RATIONALE_MAX} characters.`,
    });
  const forwarded = req.headers["x-forwarded-for"];
  const address =
    (Array.isArray(forwarded) ? forwarded[0] : forwarded)
      ?.split(",")[0]
      ?.trim() ||
    req.socket.remoteAddress ||
    "unknown";
  if (!mayPin(address))
    return json(res, 429, { error: "Too many rationales; try again later." });
  try {
    const cid = await pin(
      opts.ipfsKey,
      rationaleDocument(specVersion, comment),
    );
    json(res, 200, { uri: `ipfs://${cid}` });
  } catch (err) {
    console.warn(`[pin rationale] ${String(err)}`);
    json(res, 502, { error: "The rationale could not be hosted." });
  }
}

/**
 * Answers a request if it is one of the app's server routes, and says whether
 * it did. A request may arrive with or without the mount path in front.
 */
export function circlesRoutes(
  opts: RouteOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<boolean> {
  return async (req, res) => {
    const url = new URL(req.url ?? "/", "http://circles");
    const path =
      opts.base && url.pathname.startsWith(`${opts.base}/`)
        ? url.pathname.slice(opts.base.length)
        : url.pathname;
    if (path === "/external-circles.json") {
      await external(res);
      return true;
    }
    if (path === "/drep-power.json") {
      await drepPower(url, res);
      return true;
    }
    if (path === "/card.png") {
      const colours = palette();
      sendPng(res, siteCardSvg(SITE_CARD, colours.slices.length, colours));
      return true;
    }
    if (path === "/pin-rationale") {
      await pinRationale(opts, req, res);
      return true;
    }
    if (path.startsWith("/share/")) {
      await share(opts, url, path.slice("/share/".length), req, res);
      return true;
    }
    return false;
  };
}
