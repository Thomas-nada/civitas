import { describe, expect, it } from "vitest";

import { cardSvg, parseAmounts, sharePage, type CardPalette } from "./card";

const q = (s: string): URLSearchParams => new URLSearchParams(s);
const palette: CardPalette = {
  surface: "black",
  track: "dimgrey",
  ink: "white",
  muted: "silver",
  slices: ["red", "blue"],
  other: "grey",
};

describe("parseAmounts", () => {
  it("reads amounts and a bare total", () => {
    expect(parseAmounts(q("v=150.120.0.20"))).toEqual([150, 120, 0, 20]);
    expect(parseAmounts(q("t=300"))).toEqual([300]);
  });

  it("refuses anything else", () => {
    for (const bad of ["", "v=", "v=1.-2", "v=a", "v=0.0", "t=1.2", "v=1e9"])
      expect(parseAmounts(q(bad))).toBeNull();
    expect(parseAmounts(q(`v=${Array(25).fill(1).join(".")}`))).toBeNull();
    expect(parseAmounts(q("v=1000000001"))).toBeNull();
  });
});

describe("cardSvg", () => {
  const words = { unit: "M", caption: "ADA NCL", labels: ["A & <b>", "B"] };

  it("draws a segment and a named row per amount, largest first", () => {
    const svg = cardSvg([1, 3, 0], false, words, palette);
    expect(svg.match(/<path /g)).toHaveLength(2);
    expect(svg).toContain(">4M<");
    expect(svg).toContain(">ADA NCL<");
    expect(svg).toContain("A &amp; &lt;b&gt;");
    expect(svg.indexOf("3M · 75%")).toBeLessThan(svg.indexOf("1M · 25%"));
    expect(svg).toContain("0M · 0%");
    expect(svg.indexOf('stroke="blue"')).toBeLessThan(
      svg.indexOf('stroke="red"'),
    );
  });

  it("draws a bare total as one neutral ring with no rows", () => {
    const svg = cardSvg([300], true, words, palette);
    expect(svg).toContain('stroke="grey"');
    expect(svg).toContain(">300M<");
    expect(svg).not.toContain("·");
  });
});

describe("sharePage", () => {
  it("carries the preview tags and escapes what it is given", () => {
    const html = sharePage({
      title: 'A "circle"',
      description: "d",
      imageUrl: "https://x.test/share/k.png?v=1.2&z=<",
      circleUrl: "https://x.test/survey/k/circle?v=1.2",
    });
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain("A &quot;circle&quot;");
    expect(html).toContain("v=1.2&amp;z=&lt;");
  });
});
