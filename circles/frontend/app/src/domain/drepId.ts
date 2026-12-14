/**
 * A DRep id as someone holding their keys on the command line knows it: the
 * key hash in hex, or bech32 in either the CIP-105 form (`drep1…` over the
 * bare hash) or the CIP-129 form (`drep1…` over a header byte and the hash).
 */

import type { Credential } from "cip-179";
import { hexToBytes } from "cip-179/domain";

export type DrepIdResult =
  | { readonly ok: true; readonly credential: Credential }
  /** `script`: a well-formed id whose DRep is a script, not a key. */
  | { readonly ok: false; readonly why: "format" | "script" };

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const HASH_BYTES = 28;
/** CIP-129 header bytes of a DRep credential. */
const KEY_HEADER = 0x22;
const SCRIPT_HEADER = 0x23;

function polymod(values: readonly number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    GENERATORS.forEach((g, i) => {
      if ((top >>> i) & 1) chk ^= g;
    });
  }
  return chk;
}

/** A bech32 string's prefix and bytes, or null when it is not valid bech32. */
function bech32Decode(
  text: string,
): { prefix: string; bytes: Uint8Array } | null {
  const s = text.toLowerCase();
  const split = s.lastIndexOf("1");
  if (split < 1 || s.length - split < 7 || text !== s) return null;
  const prefix = s.slice(0, split);
  const words = [...s.slice(split + 1)].map((c) => CHARSET.indexOf(c));
  if (words.some((w) => w < 0)) return null;
  const expanded = [
    ...[...prefix].map((c) => c.charCodeAt(0) >>> 5),
    0,
    ...[...prefix].map((c) => c.charCodeAt(0) & 31),
  ];
  if (polymod([...expanded, ...words]) !== 1) return null;
  const bytes: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const w of words.slice(0, -6)) {
    acc = (acc << 5) | w;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >>> bits) & 0xff);
    }
  }
  if (bits >= 5 || (acc & ((1 << bits) - 1)) !== 0) return null;
  return { prefix, bytes: Uint8Array.from(bytes) };
}

const key = (keyHash: Uint8Array): DrepIdResult => ({
  ok: true,
  credential: { type: "key", keyHash },
});

export function parseDrepId(input: string): DrepIdResult {
  const text = input.trim();
  if (/^[0-9a-fA-F]{56}$/.test(text)) return key(hexToBytes(text));
  const decoded = bech32Decode(text);
  if (!decoded) return { ok: false, why: "format" };
  const { prefix, bytes } = decoded;
  if (prefix === "drep_script" && bytes.length === HASH_BYTES)
    return { ok: false, why: "script" };
  if (
    (prefix === "drep" || prefix === "drep_vkh") &&
    bytes.length === HASH_BYTES
  )
    return key(bytes);
  if (prefix === "drep" && bytes.length === HASH_BYTES + 1) {
    if (bytes[0] === KEY_HEADER) return key(bytes.slice(1));
    if (bytes[0] === SCRIPT_HEADER) return { ok: false, why: "script" };
  }
  return { ok: false, why: "format" };
}
