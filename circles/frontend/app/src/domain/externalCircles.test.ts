import { describe, expect, it } from "vitest";

import {
  drepForumPages,
  parseCardanoCircles,
  parseDrepCircles,
  parseDrepForumCircle,
} from "./externalCircles";

describe("parseDrepCircles", () => {
  const file = {
    domains: [
      { key: "core", name: "Core Development & Maintenance" },
      { key: "open", name: "Open Contributions" },
    ],
    circles: [
      {
        name: "A",
        post_url: "https://x.com/a/status/1",
        proposed_ncl_ada: 200_000_000,
        allocations: [
          { label: "Core dev", domains: ["core"], ada: 150_000_000 },
          { label: "Both", domains: ["core", "open"], ada: 50_000_000 },
          { label: "Unstated", domains: ["open"], ada: null },
        ],
      },
      { name: "No numbers", proposed_ncl_ada: null, allocations: [] },
    ],
  };

  it("reads amounts as millions and names single-domain slices", () => {
    expect(parseDrepCircles(file)).toEqual([
      {
        author: "A",
        postUrl: "https://x.com/a/status/1",
        total: 200,
        slices: [
          {
            domain: "Core Development & Maintenance",
            label: "Core dev",
            value: 150,
          },
          { domain: null, label: "Both", value: 50 },
        ],
      },
      { author: "No numbers", postUrl: null, total: null, slices: [] },
    ]);
  });

  it("refuses a file without circles", () => {
    expect(() => parseDrepCircles({})).toThrow();
  });
});

describe("parseCardanoCircles", () => {
  const page = (records: unknown): string =>
    `<script id="budget-data" type="application/json">${JSON.stringify(records)}</script>
     <script>const palette = { core: ['Core development & maintenance', '#a8cf81'],
       risk: ['Legal, security & risk management', '#93bfcf'] };</script>`;

  it("reads rows, their own wording, and the post link", () => {
    const records = [
      {
        author: "B",
        handle: "b",
        post: "2",
        total: 250,
        rows: [
          ["core", 90, "Leios & core"],
          ["risk", 40],
          ["core", null],
        ],
      },
      { author: "Framework", total: null, rows: [["core", null]] },
    ];
    expect(parseCardanoCircles(page(records))).toEqual([
      {
        author: "B",
        postUrl: "https://x.com/b/status/2",
        total: 250,
        slices: [
          {
            domain: "Core development & maintenance",
            label: "Leios & core",
            value: 90,
          },
          {
            domain: "Legal, security & risk management",
            label: "Legal, security & risk management",
            value: 40,
          },
        ],
      },
      { author: "Framework", postUrl: null, total: null, slices: [] },
    ]);
  });

  it("refuses a page without the data script", () => {
    expect(() => parseCardanoCircles("<html></html>")).toThrow();
  });
});

describe("drep.forum", () => {
  it("lists the circle pages the index links to, once each", () => {
    const index = `<a href="/budget-circles/draw">Draw</a>
      <li><a href="/budget-circles/a-b">A</a></li>
      <li><a href="/budget-circles/c">C</a> <a href="/budget-circles/c">again</a></li>`;
    expect(drepForumPages(index)).toEqual([
      "https://drep.forum/budget-circles/a-b",
      "https://drep.forum/budget-circles/c",
    ]);
  });

  const page = (post: string): string =>
    `<main><h1>Dan&#39;s pool: 2027 budget circle</h1>
      <p>Total: 1.2B ada.${post}</p>
      <ul><li>Adoption &amp; Ecosystem Growth: 96.25M (proposal 252M)</li>
      <li>Applied Research: 0 (proposal 15M)</li>
      <li>Core: 1.1B (proposal 150M)</li></ul>
      <p><a href="/drep/drep1x">profile</a></p></main>`;

  it("reads a circle page's author, total, amounts and post", () => {
    const post = ` Copied from <a href="https://x.com/d/status/3">the post</a>`;
    expect(parseDrepForumCircle(page(post), "https://drep.forum/x")).toEqual({
      author: "Dan's pool",
      postUrl: "https://x.com/d/status/3",
      total: 1200,
      slices: [
        {
          domain: "Adoption & Ecosystem Growth",
          label: "Adoption & Ecosystem Growth",
          value: 96.25,
        },
        { domain: "Applied Research", label: "Applied Research", value: 0 },
        { domain: "Core", label: "Core", value: 1100 },
      ],
    });
  });

  it("points at the circle's own page when it names no post", () => {
    expect(
      parseDrepForumCircle(page(""), "https://drep.forum/x")?.postUrl,
    ).toBe("https://drep.forum/x");
  });

  it("is null for a page that is not a circle's", () => {
    expect(
      parseDrepForumCircle("<main><h1>Page not found</h1></main>", "u"),
    ).toBeNull();
  });
});
