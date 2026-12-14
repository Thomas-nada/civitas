import { describe, expect, it } from "vitest";

import { parseCardanoCircles, parseDrepCircles } from "./externalCircles";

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
