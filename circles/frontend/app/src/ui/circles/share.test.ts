import { describe, expect, it, vi } from "vitest";

import { shareUrl } from "./share";

vi.stubGlobal("location", { origin: "https://app.test" });

describe("shareUrl", () => {
  it("carries amounts by option index, zeros included", () => {
    const slices = [
      { option: 2, label: "C", value: 50 },
      { option: 0, label: "A", value: 20 },
    ];
    expect(shareUrl({ slices, total: 70 }, "ab:0")).toBe(
      "https://app.test/share/ab%3A0?v=20.0.50",
    );
  });

  it("carries a bare total", () => {
    expect(shareUrl({ slices: [], total: 300 }, "ab:0")).toBe(
      "https://app.test/share/ab%3A0?t=300",
    );
  });
});
