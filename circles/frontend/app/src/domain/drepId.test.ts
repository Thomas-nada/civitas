import { describe, expect, it } from "vitest";
import { bytesToHex } from "cip-179/domain";
import { drepId } from "cip-179/evolution";

import { drepIdOf, parseDrepId } from "./drepId";

const HASH = Uint8Array.from({ length: 28 }, (_, i) => i * 7 + 3);
const hex = bytesToHex(HASH);

const keyOf = (text: string): string | null => {
  const c = parseDrepId(text);
  return c?.type === "key" ? bytesToHex(c.keyHash) : null;
};

describe("parseDrepId", () => {
  it("reads the hex key hash", () => {
    expect(keyOf(`  ${hex}\n`)).toBe(hex);
  });

  it("reads the id the library writes for a key", () => {
    expect(keyOf(drepId({ type: "key", keyHash: HASH }))).toBe(hex);
  });

  it("reads the older form over the bare hash", () => {
    // CIP-105 test vector: the same key as hash and as `drep1…`.
    expect(
      keyOf("drep15k6929drl7xt0spvudgcxndryn4kmlzpk4meed0xhqe25nle07s"),
    ).toBe("a5b45515a3ff8cb7c02ce351834da324eb6dfc41b5779cb5e6b832aa");
  });

  it("reads a script DRep as a script credential", () => {
    expect(parseDrepId(drepId({ type: "script", scriptHash: HASH }))).toEqual({
      type: "script",
      scriptHash: HASH,
    });
  });

  it("refuses anything else", () => {
    const id = drepId({ type: "key", keyHash: HASH });
    for (const bad of [
      "",
      "drep1",
      hex.slice(2),
      id.slice(0, -1) + (id.endsWith("q") ? "p" : "q"),
      id.toUpperCase().replace("DREP1", "drep1"),
      "stake1uyehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gh6ffgw",
    ])
      expect(parseDrepId(bad), bad).toBeNull();
  });
});

describe("drepIdOf", () => {
  it("writes the id the library writes, for a key and for a script", () => {
    const key = { type: "key", keyHash: HASH } as const;
    const script = { type: "script", scriptHash: HASH } as const;
    expect(drepIdOf(key)).toBe(drepId(key));
    expect(drepIdOf(script)).toBe(drepId(script));
  });
});
