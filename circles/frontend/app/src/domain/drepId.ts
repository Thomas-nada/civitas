/**
 * A DRep id as someone holding their keys on the command line knows it: the
 * key hash in hex, or bech32 in either the CIP-105 form (`drep1…` over the
 * bare hash, `drep_script1…` for a script) or the CIP-129 form (`drep1…` over
 * a header byte and the hash).
 */

import type { Credential } from "cip-179";
import { hexToBytes } from "cip-179/domain";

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

/** The CIP-129 `drep1…` id of a DRep credential, the form explorers and Koios use. */
export function drepIdOf(credential: Credential): string {
  const bytes =
    credential.type === "key"
      ? [KEY_HEADER, ...credential.keyHash]
      : [SCRIPT_HEADER, ...credential.scriptHash];
  const words: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      words.push((acc >>> bits) & 31);
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) words.push((acc << (5 - bits)) & 31);
  const prefix = "drep";
  const expanded = [
    ...[...prefix].map((c) => c.charCodeAt(0) >>> 5),
    0,
    ...[...prefix].map((c) => c.charCodeAt(0) & 31),
  ];
  const mod = polymod([...expanded, ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map((i) => (mod >>> (5 * (5 - i))) & 31);
  return `${prefix}1${[...words, ...checksum].map((w) => CHARSET[w]).join("")}`;
}

const key = (keyHash: Uint8Array): Credential => ({ type: "key", keyHash });
const script = (scriptHash: Uint8Array): Credential => ({
  type: "script",
  scriptHash,
});

/**
 * The credential a DRep id names, or null when the text is not one. Bare hex
 * is read as a key hash: it does not say which kind it is.
 */
export function parseDrepId(input: string): Credential | null {
  const text = input.trim();
  if (/^[0-9a-fA-F]{56}$/.test(text)) return key(hexToBytes(text));
  const decoded = bech32Decode(text);
  if (!decoded) return null;
  const { prefix, bytes } = decoded;
  if (bytes.length === HASH_BYTES) {
    if (prefix === "drep" || prefix === "drep_vkh") return key(bytes);
    if (prefix === "drep_script") return script(bytes);
  }
  if (prefix === "drep" && bytes.length === HASH_BYTES + 1) {
    if (bytes[0] === KEY_HEADER) return key(bytes.slice(1));
    if (bytes[0] === SCRIPT_HEADER) return script(bytes.slice(1));
  }
  return null;
}
