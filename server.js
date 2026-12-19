const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { URL, pathToFileURL } = require("url");
const surveys = require("./lib/surveys");
const { handleAdventProgress } = require("./lib/adventProgress");
// BLAKE2b — pure JS, RFC 7693, no external deps. `outlen` is the digest length
// in bytes: 32 for metadata hashes, 28 for Cardano key/credential hashes.
function blake2b(data, outlen = 32) {
  const bytes = Buffer.isBuffer(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : data instanceof Uint8Array
    ? data
    : new Uint8Array(Buffer.from(String(data)));
  const m64 = 0xffffffffffffffffn;
  const IV = [
    0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn,
    0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
    0x510e527fade682d1n, 0x9b05688c2b3e6c1fn,
    0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
  ];
  const SIGMA = [
    [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],
    [14,10,4,8,9,15,13,6,1,12,0,2,11,7,5,3],
    [11,8,12,0,5,2,15,13,10,14,3,6,7,1,9,4],
    [7,9,3,1,13,12,11,14,2,6,5,10,4,0,15,8],
    [9,0,5,7,2,4,10,15,14,1,11,12,6,8,3,13],
    [2,12,6,10,0,11,8,3,4,13,7,5,15,14,1,9],
    [12,5,1,15,14,13,4,10,0,7,6,3,9,2,8,11],
    [13,11,7,14,12,1,3,9,5,0,15,4,8,6,2,10],
    [6,15,14,9,11,3,0,8,12,2,13,7,1,4,10,5],
    [10,2,8,4,7,6,1,5,15,11,9,14,3,12,13,0],
  ];
  const rotr64 = (x, r) => ((x >> BigInt(r)) | (x << BigInt(64 - r))) & m64;
  function G(v, a, b, c, d, x, y) {
    v[a] = (v[a] + v[b] + x) & m64;
    v[d] = rotr64(v[d] ^ v[a], 32);
    v[c] = (v[c] + v[d]) & m64;
    v[b] = rotr64(v[b] ^ v[c], 24);
    v[a] = (v[a] + v[b] + y) & m64;
    v[d] = rotr64(v[d] ^ v[a], 16);
    v[c] = (v[c] + v[d]) & m64;
    v[b] = rotr64(v[b] ^ v[c], 63);
  }
  function compress(h, m, t, last) {
    const v = [...h, ...IV];
    v[12] ^= t & m64;
    if (last) v[14] ^= m64;
    for (let i = 0; i < 12; i++) {
      const s = SIGMA[i % 10];
      G(v,0,4,8,12,m[s[0]],m[s[1]]); G(v,1,5,9,13,m[s[2]],m[s[3]]);
      G(v,2,6,10,14,m[s[4]],m[s[5]]); G(v,3,7,11,15,m[s[6]],m[s[7]]);
      G(v,0,5,10,15,m[s[8]],m[s[9]]); G(v,1,6,11,12,m[s[10]],m[s[11]]);
      G(v,2,7,8,13,m[s[12]],m[s[13]]); G(v,3,4,9,14,m[s[14]],m[s[15]]);
    }
    for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
  }
  const h = [...IV];
  h[0] ^= 0x0000000001010000n ^ BigInt(outlen); // param: digest_len=outlen, key_len=0, fanout=1, depth=1
  const BLOCK = 128;
  const padLen = Math.max(BLOCK, Math.ceil(bytes.length / BLOCK) * BLOCK);
  const padded = new Uint8Array(padLen);
  padded.set(bytes);
  const numBlocks = padLen / BLOCK;
  for (let bi = 0; bi < numBlocks; bi++) {
    const off = bi * BLOCK;
    const m = [];
    for (let wi = 0; wi < 16; wi++) {
      let w = 0n;
      for (let b = 7; b >= 0; b--) w = (w << 8n) | BigInt(padded[off + wi * 8 + b]);
      m.push(w);
    }
    const isLast = bi === numBlocks - 1;
    const count = BigInt(isLast ? bytes.length : (bi + 1) * BLOCK);
    compress(h, m, count, isLast);
  }
  const out = Buffer.alloc(outlen);
  for (let i = 0; i < outlen; i++) out[i] = Number((h[i >> 3] >> BigInt(8 * (i & 7))) & 0xffn);
  return out;
}
function blake2b256(data) {
  return blake2b(data, 32);
}

function loadDotEnv() {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim();
    if (!(key in process.env)) process.env[key] = value;
  }
}

process.on("unhandledRejection", (reason) => {
  console.error("[server] Unhandled rejection (non-fatal):", reason?.message ?? reason);
});

loadDotEnv();

function parseUtcHourList(input, fallback) {
  const raw = String(input || "")
    .split(",")
    .map((x) => Number(String(x).trim()))
    .filter((x) => Number.isInteger(x) && x >= 0 && x <= 23);
  const unique = Array.from(new Set(raw)).sort((a, b) => a - b);
  return unique.length > 0 ? unique : fallback;
}

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 8080);
const CANONICAL_URL = (process.env.CANONICAL_URL || "https://www.civitasexplorer.com").replace(/\/+$/, ""); // the public origin, for canonical links, sitemap and robots
const BLOCKFROST_BASE_URL = process.env.BLOCKFROST_BASE_URL || "https://cardano-mainnet.blockfrost.io/api/v0";
const BLOCKFROST_API_KEY = process.env.BLOCKFROST_API_KEY || "";
const BLOCKFROST_IPFS_KEY = process.env.BLOCKFROST_IPFS_KEY || "";
const BLOCKFROST_MAX_RETRIES = Number(process.env.BLOCKFROST_MAX_RETRIES || 3);
const BLOCKFROST_REQUEST_TIMEOUT_MS = Number(process.env.BLOCKFROST_REQUEST_TIMEOUT_MS || 10000);
const BLOCKFROST_REQUEST_DELAY_MS = Number(process.env.BLOCKFROST_REQUEST_DELAY_MS || 180);
const KOIOS_BASE_URL = process.env.KOIOS_BASE_URL || "https://api.koios.rest/api/v1";
const KOIOS_API_KEY = process.env.KOIOS_API_KEY || "";
const KOIOS_MAX_RETRIES = Number(process.env.KOIOS_MAX_RETRIES || 4);
const KOIOS_REQUEST_TIMEOUT_MS = Number(process.env.KOIOS_REQUEST_TIMEOUT_MS || 15000);
const KOIOS_REQUEST_DELAY_MS = Number(process.env.KOIOS_REQUEST_DELAY_MS || 120);
const CGOV_PROPOSAL_API_BASE = process.env.CGOV_PROPOSAL_API_BASE || "https://app.cgov.io/api/proposal";
const GUARDRAILS_REFERENCE_PRESETS_JSON = process.env.GUARDRAILS_REFERENCE_PRESETS_JSON || "";
const SPO_RATIONALE_USE_CGOV_FALLBACK = String(process.env.SPO_RATIONALE_USE_CGOV_FALLBACK || "true").toLowerCase() !== "false";
const CC_RATIONALE_USE_CGOV_FALLBACK = String(process.env.CC_RATIONALE_USE_CGOV_FALLBACK || "true").toLowerCase() !== "false";
const DREP_RATIONALE_USE_CGOV_FALLBACK = String(process.env.DREP_RATIONALE_USE_CGOV_FALLBACK || "true").toLowerCase() !== "false";
const DREP_PARTICIPATION_START_EPOCH = Number(process.env.DREP_PARTICIPATION_START_EPOCH || 534);
const GUARDRAILS_CACHE_TTL_MS = Number(process.env.GUARDRAILS_CACHE_TTL_MS || 120_000);
const AUTO_START_SCHEDULER = String(process.env.AUTO_START_SCHEDULER || "false").toLowerCase() === "true";
const SKIP_BOOT_HYDRATION = String(process.env.SKIP_BOOT_HYDRATION || "true").toLowerCase() === "true";
const DREP_RATIONALE_WARM_ON_PUBLISH = String(process.env.DREP_RATIONALE_WARM_ON_PUBLISH || "false").toLowerCase() === "true";
const PERSIST_RUNTIME_SNAPSHOT_ON_PUBLISH = String(process.env.PERSIST_RUNTIME_SNAPSHOT_ON_PUBLISH || "true").toLowerCase() !== "false";
const SNAPSHOT_REMOTE_URL = String(process.env.SNAPSHOT_REMOTE_URL || "").trim();
const SNAPSHOT_REMOTE_TIMEOUT_MS = Number(process.env.SNAPSHOT_REMOTE_TIMEOUT_MS || 12000);

const PROPOSAL_PAGE_SIZE = Number(process.env.PROPOSAL_PAGE_SIZE || 100);
const PROPOSAL_MAX_PAGES = Number(process.env.PROPOSAL_MAX_PAGES || 1000);
const PROPOSAL_VOTES_PAGE_SIZE = Number(process.env.PROPOSAL_VOTES_PAGE_SIZE || 100);
const PROPOSAL_VOTES_MAX_PAGES = Number(process.env.PROPOSAL_VOTES_MAX_PAGES || 200);
const PROPOSAL_SCAN_LIMIT = Number(process.env.PROPOSAL_SCAN_LIMIT || 0);
const DREP_LIMIT = Number(process.env.DREP_LIMIT || 0);
const SPO_FALLBACK_LIMIT = Number(process.env.SPO_FALLBACK_LIMIT || 0);
const SYNC_BATCH_SIZE = Number(process.env.SYNC_BATCH_SIZE || 5);
const SYNC_CONCURRENCY = Number(process.env.SYNC_CONCURRENCY || 1);
const SYNC_INTERVAL_MS = Number(process.env.SYNC_INTERVAL_MS || 3 * 60 * 60 * 1000);
const SYNC_STARTUP_DELAY_MS = Number(process.env.SYNC_STARTUP_DELAY_MS || 3000);
const DELTA_POLL_MS = Number(process.env.DELTA_POLL_MS || 10 * 60 * 1000);
const DELTA_PROPOSAL_RECENT_WINDOW_MS = Number(process.env.DELTA_PROPOSAL_RECENT_WINDOW_MS || 6 * 60 * 60 * 1000);
const DELTA_PROPOSAL_RECENT_POLL_MS = Number(process.env.DELTA_PROPOSAL_RECENT_POLL_MS || 3 * 60 * 1000);
const DELTA_PROPOSAL_IDLE_POLL_MS = Number(process.env.DELTA_PROPOSAL_IDLE_POLL_MS || 30 * 60 * 1000);
const DREP_PROFILE_REFRESH_MIN_MS = Number(process.env.DREP_PROFILE_REFRESH_MIN_MS || 6 * 60 * 60 * 1000);
const SYNC_START_UTC_HOURS = parseUtcHourList(process.env.SYNC_START_UTC_HOURS, [11, 23]);
const SNAPSHOT_EXPOSE_UTC_HOURS = parseUtcHourList(process.env.SNAPSHOT_EXPOSE_UTC_HOURS, [0, 12]);
const SNAPSHOT_PATH = process.env.SNAPSHOT_PATH || path.join(__dirname, "snapshot.accountability.json");
const SNAPSHOT_SEED_PATH = process.env.SNAPSHOT_SEED_PATH || path.join(__dirname, "snapshot.seed.json");
const SNAPSHOT_SCHEMA_VERSION = Number(process.env.SNAPSHOT_SCHEMA_VERSION || 1);
const SNAPSHOT_HISTORY_DIR = process.env.SNAPSHOT_HISTORY_DIR || path.join(__dirname, "snapshot_history");
const NCL_SNAPSHOT_PATH = process.env.NCL_SNAPSHOT_PATH || path.join(__dirname, "snapshot.ncl.json");
const EPOCH_SNAPSHOT_START_EPOCH = Number(process.env.EPOCH_SNAPSHOT_START_EPOCH || 507);
const SHELLEY_EPOCH_208_START_UNIX = 1596059091;
const CARDANO_EPOCH_SECONDS = 432000;
const VOTE_TX_TIME_MAX_LOOKUPS = Number(process.env.VOTE_TX_TIME_MAX_LOOKUPS || 40000);
const VOTE_TX_TIME_CACHE_PATH = process.env.VOTE_TX_TIME_CACHE_PATH || path.join(__dirname, "cache.voteTxTimes.json");
const VOTE_TX_RATIONALE_MAX_LOOKUPS = Number(process.env.VOTE_TX_RATIONALE_MAX_LOOKUPS || 2000);
const VOTE_TX_RATIONALE_MAX_DURATION_MS = Number(process.env.VOTE_TX_RATIONALE_MAX_DURATION_MS || 6 * 60 * 1000);
const VOTE_TX_RATIONALE_CACHE_PATH = process.env.VOTE_TX_RATIONALE_CACHE_PATH || path.join(__dirname, "cache.voteTxRationales.json");
const SPO_PROFILE_CACHE_PATH = process.env.SPO_PROFILE_CACHE_PATH || path.join(__dirname, "cache.spoProfiles.json");
const DREP_META_CACHE_PATH = process.env.DREP_META_CACHE_PATH || path.join(__dirname, "cache.drepMeta.json");
const DREP_META_CACHE_TTL_MS = Number(process.env.DREP_META_CACHE_TTL_MS || 48 * 60 * 60 * 1000);
const FRONTEND_DIST_PATH = process.env.FRONTEND_DIST_PATH || path.join(__dirname, "frontend", "dist");
const BUG_REPORTS_PATH = process.env.BUG_REPORTS_PATH || path.join(__dirname, "reports", "bug_reports.ndjson");
const BUG_REPORTS_TOKEN = String(process.env.BUG_REPORTS_TOKEN || "").trim();
const OPERATIONS_API_TOKEN = String(
  process.env.OPERATIONS_API_TOKEN || process.env.OPS_API_TOKEN || BUG_REPORTS_TOKEN || ""
).trim();
const BUG_REPORT_RATE_LIMIT_MAX = Number(process.env.BUG_REPORT_RATE_LIMIT_MAX || 6);
const BUG_REPORT_RATE_LIMIT_WINDOW_MS = Number(process.env.BUG_REPORT_RATE_LIMIT_WINDOW_MS || 60_000);
const OPS_RATE_LIMIT_MAX = Number(process.env.OPS_RATE_LIMIT_MAX || 12);
const OPS_RATE_LIMIT_WINDOW_MS = Number(process.env.OPS_RATE_LIMIT_WINDOW_MS || 60_000);
const WALLET_DELEGATION_CACHE_TTL_MS = Number(process.env.WALLET_DELEGATION_CACHE_TTL_MS || 10 * 60 * 1000);
const SPECIAL_DREP_REFRESH_MS = Number(process.env.SPECIAL_DREP_REFRESH_MS || 15 * 60 * 1000);
const SPECIAL_DREP_IDS = {
  alwaysAbstain: "drep_always_abstain",
  alwaysNoConfidence: "drep_always_no_confidence"
};
const CC_NAME_OVERRIDES_BY_HOT = {
  // Seated by "Update Constitutional Committee 2026" (enacted epoch 654,
  // terms to epoch 799); names and cold credentials from that action's
  // rationale table, hot keys from the Koios roster.
  cc_hot1q2ccqmm64956nc65aw65gcn9354c3ldlfqp03qh2v2y5ueqhzw8g4: "Marek Mahut",
  cc_hot1qgsl88anw66s9yg9hqzux6yujm3wwgcd8mjdt92pp7qn7nqcsc3nq: "Leandros BSP",
  cc_hot1qf5tkz6zwcpplq3kgpt2486d8za943vmymqkdjl249qgw3s2y5r9y: "Phil_uplc",
  // Seated to epoch 726.
  cc_hot1qdjx6xe6e9zk3fpzk6rakmz84n0cf8ckwjvz4e8e5j2tuscr7ckq4: "Tingvard",
  cc_hot1qvh20fuwhy2dnz9e6d5wmzysduaunlz5y9n8m6n2xen3pmqqvyw8v: "Eastern Cardano Council",
  cc_hot1qdc65ke6jfq2q25fcn3g89tea30tvrzpptc2tw6g8cdc7pqtmus0y: "Ace Alliance",
  // Resolved from on-chain vote metadata anchors.
  cc_hot1qwz0aw5583t56fvcg96ulqjhjk0xkwsuvs2rmp0xflhkh4g5e22ce: "Cardano Curia",
  cc_hot1qde96n2yfxvx2pc4xm25va9ssqezh5mxhc2n8rdjyxq8kvgwwujd9: "Cardano Japan Council",
  // Historical/expired CC members (resolved via vote-history + rationale author metadata).
  cc_hot1qvr7p6ms588athsgfd0uez5m9rlhwu3g9dt7wcxkjtr4hhsq6ytv2: "Cardano Atlantic Council",
  cc_hot1qv7fa08xua5s7qscy9zct3asaa5a3hvtdc8sxexetcv3unq7cfkq5: "Input | Output",
  cc_hot1qwzuglw5hx3wwr5gjewerhtfhcvz64s9kgam2fgtrj2t7eqs00fzv: "Intersect Constitutional Council",
  cc_hot1qdnedkra2957t6xzzwygdgyefd5ctpe4asywauqhtzlu9qqkttvd9: "Cardano Foundation",
  cc_hot1q0wzkpcxzzfs4mf4yk6yx7d075vqtyx2tnxsr256he6gnwq6yfy5w: "Emurgo",
  cc_hot1qdqp9j44qfnwlkx9h78kts8hvee4ycc7czrw0xl4lqhsw4gcxgkpt: "Cardano Japan"
};
const CC_COLD_OVERRIDES_BY_HOT = {
  // Interim/legacy CC members (source: CExplorer gov_action detail for
  // "Replace Interim Constitutional Committee").
  cc_hot1qvr7p6ms588athsgfd0uez5m9rlhwu3g9dt7wcxkjtr4hhsq6ytv2:
    "cc_cold1zv6fu40c86d0yjqnum9ndr0k4qxn39gm9ge5mlxly6q42kqmjmzyj", // Cardano Atlantic Council
  cc_hot1qdnedkra2957t6xzzwygdgyefd5ctpe4asywauqhtzlu9qqkttvd9:
    "cc_cold1zwmqzgp5hg98ujhmhuk859pjlzpy4mjjnxjguw8yr22jdps6c64hp", // Cardano Foundation
  cc_hot1qwzuglw5hx3wwr5gjewerhtfhcvz64s9kgam2fgtrj2t7eqs00fzv:
    "cc_cold1z0cdctqqmy4y25sjv7lz6h0pcjzld7w3g3nd0ctqv2yheacw3r2se", // Intersect
  cc_hot1qv7fa08xua5s7qscy9zct3asaa5a3hvtdc8sxexetcv3unq7cfkq5:
    "cc_cold1z00saqaaue2pdkk7tv0e0el3zhxpl7ve259dj6y9q7plu5qwvxfy9", // Input | Output (IOG)
  cc_hot1qdqp9j44qfnwlkx9h78kts8hvee4ycc7czrw0xl4lqhsw4gcxgkpt:
    "cc_cold1z05pvken9qp8acxhfv0sw2vvkzf0mxd2w6t6zsm0txtlvfgu4d0fp", // Cardano Japan (interim credential)
  cc_hot1q0wzkpcxzzfs4mf4yk6yx7d075vqtyx2tnxsr256he6gnwq6yfy5w:
    "cc_cold1z08gkda89vtc5dam6v3km2nm9s2ce8fkqnn65en7d3sqfdc3xtps9" // Emurgo
};
const CC_EPOCH_OVERRIDES_BY_HOT = {
  cc_hot1qvr7p6ms588athsgfd0uez5m9rlhwu3g9dt7wcxkjtr4hhsq6ytv2: {
    seatStartEpoch: 507,
    expirationEpoch: 596,
    status: "retired"
  },
  cc_hot1qv7fa08xua5s7qscy9zct3asaa5a3hvtdc8sxexetcv3unq7cfkq5: {
    seatStartEpoch: 507,
    expirationEpoch: 580
  },
  cc_hot1qwzuglw5hx3wwr5gjewerhtfhcvz64s9kgam2fgtrj2t7eqs00fzv: {
    seatStartEpoch: 507,
    expirationEpoch: 580
  },
  cc_hot1qdnedkra2957t6xzzwygdgyefd5ctpe4asywauqhtzlu9qqkttvd9: {
    seatStartEpoch: 507,
    expirationEpoch: 580
  },
  cc_hot1q0wzkpcxzzfs4mf4yk6yx7d075vqtyx2tnxsr256he6gnwq6yfy5w: {
    seatStartEpoch: 507,
    expirationEpoch: 580
  },
  cc_hot1qdqp9j44qfnwlkx9h78kts8hvee4ycc7czrw0xl4lqhsw4gcxgkpt: {
    seatStartEpoch: 507,
    expirationEpoch: 580
  }
};
const CC_EPOCH_OVERRIDES_BY_NAME = {
  "cardano atlantic council": { seatStartEpoch: 507, expirationEpoch: 596, status: "retired" },
  "intersect constitutional council": { seatStartEpoch: 507, expirationEpoch: 580 },
  "emurgo": { seatStartEpoch: 507, expirationEpoch: 580 },
  "cardano foundation": { seatStartEpoch: 507, expirationEpoch: 580 },
  "cardano japan": { seatStartEpoch: 507, expirationEpoch: 580 },
  "input | output": { seatStartEpoch: 507, expirationEpoch: 580 },
  "input output": { seatStartEpoch: 507, expirationEpoch: 580 }
};
const GUARDRAILS_REFERENCE_PRESETS = (() => {
  const parsed = parseMaybeJsonObject(GUARDRAILS_REFERENCE_PRESETS_JSON);
  if (!parsed) return {};
  return parsed;
})();

let bech32Codec = null;
try {
  bech32Codec = require("./frontend/node_modules/bech32").bech32;
} catch {
  bech32Codec = null;
}

function bech32IdToHex(value) {
  const raw = String(value || "").trim();
  if (!raw || !bech32Codec) return "";
  try {
    const decoded = bech32Codec.decode(raw, 2048);
    const bytes = bech32Codec.fromWords(decoded.words);
    return Buffer.from(bytes).toString("hex").toLowerCase();
  } catch {
    return "";
  }
}

// Extract the 28-byte payment key hash (hex) from a Cardano shelley address
// (addr1…). The address payload is [header_byte][payment_part(28)][stake_part?];
// for key-based payment credentials the payment part is the key hash. Returns
// null for script-payment addresses, Byron addresses, or anything unparseable.
function paymentKeyHashFromAddress(addr) {
  const raw = String(addr || "").trim();
  if (!raw || !bech32Codec || !raw.startsWith("addr")) return null;
  try {
    const decoded = bech32Codec.decode(raw, 2048);
    const bytes = Buffer.from(bech32Codec.fromWords(decoded.words));
    if (bytes.length < 29) return null;
    // High nibble of header = address type. Types 0,1,2,3,6,7 have a key/script
    // payment part in bytes[1..29]; type 1,3,5,7 use a script — odd low bit of
    // the type nibble. We only treat key-payment types as a key hash.
    const addrType = bytes[0] >> 4;
    const paymentIsScript = addrType === 1 || addrType === 3 || addrType === 5 || addrType === 7;
    if (paymentIsScript) return null;
    return bytes.slice(1, 29).toString("hex").toLowerCase();
  } catch {
    return null;
  }
}

const CC_HOT_HEX_TO_HOT_CREDENTIAL = (() => {
  const map = new Map();
  for (const hotCredential of Object.keys(CC_NAME_OVERRIDES_BY_HOT)) {
    const hex = bech32IdToHex(hotCredential);
    if (!hex) continue;
    map.set(hex, hotCredential);
    // Some upstream payloads expose committee key hashes without the leading key-type byte (02/03).
    if (hex.length === 58 && (hex.startsWith("02") || hex.startsWith("03"))) {
      map.set(hex.slice(2), hotCredential);
    }
  }
  return Object.fromEntries(map.entries());
})();

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

const CONFIGURED_BLOCKFROST_NETWORK = detectBlockfrostNetworkFromBaseUrl();

function getSnapshotNetwork(payload) {
  return String(payload?.network || "").trim().toLowerCase();
}

function withSnapshotNetwork(payload) {
  const fallback = getSnapshotNetwork(payload) || "unknown";
  const network = CONFIGURED_BLOCKFROST_NETWORK === "unknown" ? fallback : CONFIGURED_BLOCKFROST_NETWORK;
  return {
    ...payload,
    network
  };
}

function snapshotMatchesConfiguredNetwork(payload) {
  if (!payload || typeof payload !== "object") return false;
  if (CONFIGURED_BLOCKFROST_NETWORK === "unknown") return true;
  const snapshotNetwork = getSnapshotNetwork(payload);
  if (!snapshotNetwork) return true;
  return snapshotNetwork === CONFIGURED_BLOCKFROST_NETWORK;
}

let snapshot = {
  schemaVersion: SNAPSHOT_SCHEMA_VERSION,
  network: CONFIGURED_BLOCKFROST_NETWORK === "unknown" ? "unknown" : CONFIGURED_BLOCKFROST_NETWORK,
  generatedAt: null,
  proposalCount: 0,
  scannedProposalCount: 0,
  processedProposalCount: 0,
  skippedProposalCount: 0,
  voteFetchErrorCount: 0,
  partial: true,
  notice: "No snapshot available yet. Initial sync is pending.",
  proposalInfo: {},
  specialDreps: {},
  dreps: [],
  committeeMembers: [],
  spos: []
};

let syncState = {
  syncing: false,
  lastStartedAt: null,
  lastCompletedAt: null,
  lastError: null,
  totalProposals: 0,
  scannedProposals: 0,
  processedProposals: 0,
  lastSyncMode: null,       // "full" | "delta"
  lastEpochAtSync: null,    // epoch number at the time of last completed sync
};
let pendingSnapshot = null;
let pendingSnapshotBuiltAt = null;
const sseClients = new Set();

// ── CIP index / content cache ─────────────────────────────────────────────
const CIP_INDEX_TTL_MS = Number(process.env.CIP_INDEX_TTL_MS || 24 * 60 * 60 * 1000);
const CIP_CONTENT_TTL_MS = Number(process.env.CIP_CONTENT_TTL_MS || 24 * 60 * 60 * 1000);
const CIP_FETCH_BATCH = 15;
const GITHUB_TOKEN = String(process.env.GITHUB_TOKEN || "").trim();
let cipIndexCache = { fetchedAt: 0, cips: [] };
const cipContentCache = {};


// ── Surveys (CIP-179) via Tessera ────────────────────────────────
// Surveys are read from a Tessera backend (the reference CIP-179 indexer);
// see lib/surveys.js. Mainnet by default, like the rest of Civitas.
const TESSERA_BACKEND_URL = process.env.TESSERA_BACKEND_URL || "https://tessera-backend-mainnet.matthieu-pizenberg.workers.dev";
const TESSERA_APP_URL = process.env.TESSERA_APP_URL || "https://tessera-mainnet.matthieu-pizenberg.workers.dev";
const SURVEY_LIST_TTL_MS = Number(process.env.SURVEY_LIST_TTL_MS || 120_000);
const SURVEY_BUNDLE_TTL_MS = Number(process.env.SURVEY_BUNDLE_TTL_MS || 60_000);
let surveyReaderInstance = null;
function surveyReader() {
  if (!surveyReaderInstance) {
    surveyReaderInstance = surveys.createSurveyReader({
      backendUrl: TESSERA_BACKEND_URL,
      appUrl: TESSERA_APP_URL,
      network: "mainnet",
      listTtlMs: SURVEY_LIST_TTL_MS,
      bundleTtlMs: SURVEY_BUNDLE_TTL_MS,
      // The live tally weights DRep responses by the voting power the
      // snapshot already holds, keyed by CIP-129 id.
      getPowerLookup: () => surveys.buildDrepPowerLookup(surveyPowerSnapshot(), drepIdFromCredentialHash),
    });
  }
  return surveyReaderInstance;
}
// The snapshot the live tally weights DReps by: the in-memory one once it
// holds DReps, else the seed file (a fresh process with boot hydration
// skipped has an empty snapshot until the first sync).
let surveyPowerSeed = null;
function surveyPowerSnapshot() {
  if (Array.isArray(snapshot?.dreps) && snapshot.dreps.length > 0) return snapshot;
  if (surveyPowerSeed === null) {
    try {
      const parsed = JSON.parse(fs.readFileSync(SNAPSHOT_SEED_PATH, "utf8"));
      surveyPowerSeed = Array.isArray(parsed?.dreps) ? parsed : false;
    } catch {
      surveyPowerSeed = false;
    }
  }
  return surveyPowerSeed || snapshot;
}

let epochBackfillState = {
  running: false,
  lastStartedAt: null,
  lastCompletedAt: null,
  lastError: null,
  targetCount: 0,
  completedCount: 0
};
let voteTxTimeCache = {};
let voteTxRationaleCache = {};
let drepMetaCache = {};
const cgovSpoRationaleLookupCache = new Map();
const cgovCommitteeRationaleLookupCache = new Map();
const cgovDrepRationaleLookupCache = new Map();
const cgovProposalDetailCache = new Map();
let committeeRationaleEnrichCache = { key: "", rows: null };
let committeeRationaleEnrichPromise = null;
let committeeRationaleEnrichPromiseKey = "";
let committeeVoteTimeHydrationPromise = null;
let committeeVoteTimeHydrationKey = "";
const guardrailsLatestCache = new Map();
let specialDrepsCache = {
  fetchedAt: 0,
  value: {}
};
let spoFallbackCache = {
  fetchedAt: 0,
  rows: []
};
let spoFallbackRefreshPromise = null;
let spoProfileCache = {
  byPool: {}
};
let spoProfileDirty = false;
let spoProfileRefreshPromise = null;
const spoProfileRefreshQueue = new Set();
let spoDelegationWarmPromise = null;
let spoDelegationWarmAt = 0;
const NCL_PERIODS = {
  current: {
    key: "current",
    label: "Current NCL Window",
    startEpoch: 613,
    endEpoch: 713,
    limitAda: 500000000
  },
  previous: {
    key: "previous",
    label: "Previous NCL Window",
    startEpoch: 532,
    endEpoch: 612,
    limitAda: 350000000
  }
};
const NCL_DATA_SOURCE = "snapshot-proposalinfo-v1";
let nclCache = {
  fetchedAt: 0,
  byPeriod: {}
};
const nclRefreshPromises = {};
const voteRationaleCache = new Map();
const voteRationaleResultCache = new Map();
const drepRationaleByProposalVoter = new Map();
const proposalMetadataCache = new Map(); // proposalId -> { payload, cachedAt }
const proposalDeltaPollState = new Map();
const drepProfileRefreshState = new Map();
let lastTopDrepStatusRefreshAt = 0; // Phase 3c: periodic status/VP refresh for top DReps
let drepRationaleWarmState = {
  running: false,
  lastStartedAt: null,
  lastCompletedAt: null,
  lastError: null,
  scannedProposals: 0,
  updatedVotes: 0
};

let lastRequestAt = 0;
let lastKoiosRequestAt = 0;
const walletDelegationCache = new Map();
let latestChainEpochCache = { value: null, cachedAt: 0 };
const proposalVotingSummaryCache = new Map();
const PROPOSAL_VOTING_SUMMARY_TTL_MS = 15 * 60 * 1000;
const opsRequestMetrics = {
  startedAt: new Date().toISOString(),
  blockfrost: {
    total: 0,
    ok: 0,
    failed: 0,
    byEndpoint: {}
  },
  koios: {
    total: 0,
    ok: 0,
    failed: 0,
    byEndpoint: {}
  }
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeMetricsEndpoint(endpointWithQuery) {
  const raw = String(endpointWithQuery || "").trim();
  if (!raw) return "/";
  const pathOnly = raw.split("?")[0] || "/";
  const parts = pathOnly.split("/").filter(Boolean);
  const normalized = parts.map((segment) => {
    const s = String(segment || "").trim();
    if (!s) return s;
    if (/^[0-9]+$/.test(s)) return ":n";
    if (/^[a-f0-9]{24,}$/i.test(s)) return ":id";
    if ((s.startsWith("stake") || s.startsWith("pool") || s.startsWith("drep") || s.startsWith("cc_")) && s.length > 16) return ":id";
    if (s.length > 42) return ":id";
    return s;
  });
  return `/${normalized.join("/")}`;
}

function recordOpsProviderRequest(provider, endpointWithQuery, ok, statusCode, durationMs) {
  const key = provider === "koios" ? "koios" : "blockfrost";
  const bucket = opsRequestMetrics[key];
  const endpoint = normalizeMetricsEndpoint(endpointWithQuery);
  if (!bucket.byEndpoint[endpoint]) {
    bucket.byEndpoint[endpoint] = {
      total: 0,
      ok: 0,
      failed: 0,
      lastStatus: null,
      lastDurationMs: 0,
      totalDurationMs: 0,
      lastAt: null
    };
  }
  const row = bucket.byEndpoint[endpoint];
  bucket.total += 1;
  row.total += 1;
  if (ok) {
    bucket.ok += 1;
    row.ok += 1;
  } else {
    bucket.failed += 1;
    row.failed += 1;
  }
  row.lastStatus = Number.isFinite(Number(statusCode)) ? Number(statusCode) : null;
  row.lastDurationMs = Math.max(0, Number(durationMs || 0));
  row.totalDurationMs += row.lastDurationMs;
  row.lastAt = new Date().toISOString();
}

function buildOpsMetricsPayload() {
  const summarize = (providerBucket) => {
    const byEndpoint = providerBucket.byEndpoint || {};
    const topEndpoints = Object.entries(byEndpoint)
      .map(([endpoint, value]) => ({
        endpoint,
        ...value,
        avgDurationMs: value.total > 0 ? Math.round((Number(value.totalDurationMs || 0) / value.total) * 100) / 100 : 0
      }))
      .sort((a, b) => Number(b.total || 0) - Number(a.total || 0))
      .slice(0, 40);
    return {
      total: Number(providerBucket.total || 0),
      ok: Number(providerBucket.ok || 0),
      failed: Number(providerBucket.failed || 0),
      endpointsTracked: Object.keys(byEndpoint).length,
      topEndpoints
    };
  };
  return {
    startedAt: opsRequestMetrics.startedAt,
    now: new Date().toISOString(),
    sync: {
      syncing: Boolean(syncState.syncing),
      lastStartedAt: syncState.lastStartedAt,
      lastCompletedAt: syncState.lastCompletedAt,
      lastError: syncState.lastError,
      lastSyncMode: syncState.lastSyncMode
    },
    blockfrost: summarize(opsRequestMetrics.blockfrost),
    koios: summarize(opsRequestMetrics.koios)
  };
}

function resetOpsMetrics() {
  opsRequestMetrics.startedAt = new Date().toISOString();
  opsRequestMetrics.blockfrost = { total: 0, ok: 0, failed: 0, byEndpoint: {} };
  opsRequestMetrics.koios = { total: 0, ok: 0, failed: 0, byEndpoint: {} };
}

function json(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  });
  res.end(JSON.stringify(data));
}

function trimTo(input, maxLen) {
  const value = String(input || "").replace(/\r/g, "").trim();
  if (!value) return "";
  return value.length > maxLen ? value.slice(0, maxLen) : value;
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("Payload too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        if (!raw.trim()) {
          resolve({});
          return;
        }
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new Error("Invalid JSON payload."));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new Error("Invalid JSON payload."));
      }
    });
    req.on("error", () => reject(new Error("Failed to read request body.")));
  });
}

function readBugReports(limit = 200) {
  if (!fs.existsSync(BUG_REPORTS_PATH)) return [];
  const raw = fs.readFileSync(BUG_REPORTS_PATH, "utf8");
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const parsed = [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const row = JSON.parse(lines[i]);
      if (row && typeof row === "object") {
        if (!row.status) row.status = "open";
        parsed.push(row);
      }
    } catch {
      // Ignore malformed lines.
    }
  }
  return parsed.slice(0, limit);
}

function inferRewardAddressNetwork(rewardAddressRaw) {
  const rewardAddress = String(rewardAddressRaw || "").trim().toLowerCase();
  if (!rewardAddress) return "unknown";
  if (rewardAddress.startsWith("stake_test1")) return "testnet";
  if (rewardAddress.startsWith("stake1")) return "mainnet";
  return "unknown";
}

function readBugReportsAll() {
  if (!fs.existsSync(BUG_REPORTS_PATH)) return [];
  const raw = fs.readFileSync(BUG_REPORTS_PATH, "utf8");
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const out = [];
  for (const line of lines) {
    try {
      const row = JSON.parse(line);
      if (row && typeof row === "object") {
        if (!row.status) row.status = "open";
        out.push(row);
      }
    } catch {
      // Ignore malformed lines.
    }
  }
  return out;
}

function writeBugReportsAll(rows) {
  fs.mkdirSync(path.dirname(BUG_REPORTS_PATH), { recursive: true });
  const safeRows = Array.isArray(rows) ? rows : [];
  const body = safeRows.map((row) => JSON.stringify(row)).join("\n");
  fs.writeFileSync(BUG_REPORTS_PATH, body ? `${body}\n` : "", "utf8");
}

let bugReportsQueue = Promise.resolve();
function withBugReportsLock(task) {
  const run = bugReportsQueue.then(() => task());
  bugReportsQueue = run.catch(() => null);
  return run;
}

function readAdminTokenFromRequest(req, url) {
  const headerToken = String(req.headers["x-bug-admin-token"] || "").trim();
  if (headerToken) return headerToken;
  const auth = String(req.headers.authorization || "").trim();
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return "";
}

function tokenEquals(provided, expected) {
  const a = Buffer.from(String(provided || ""), "utf8");
  const b = Buffer.from(String(expected || ""), "utf8");
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const rateLimitBuckets = new Map();

function asSafePositiveInt(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.trunc(n);
}

function getClientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").trim();
  if (forwarded) {
    const first = forwarded.split(",")[0].trim();
    if (first) return first;
  }
  return String(req.socket?.remoteAddress || "unknown");
}

function cleanupRateLimitBuckets(nowMs) {
  if (rateLimitBuckets.size < 2048) return;
  for (const [key, bucket] of rateLimitBuckets.entries()) {
    if (!bucket || Number(bucket.resetAt || 0) <= nowMs) {
      rateLimitBuckets.delete(key);
    }
  }
}

function consumeRateLimit({ scope, key, maxRequests, windowMs }) {
  const nowMs = Date.now();
  cleanupRateLimitBuckets(nowMs);
  const safeMax = asSafePositiveInt(maxRequests, 1);
  const safeWindow = asSafePositiveInt(windowMs, 60_000);
  const bucketKey = `${scope}:${String(key || "unknown")}`;
  const existing = rateLimitBuckets.get(bucketKey);
  const current = existing && Number(existing.resetAt || 0) > nowMs
    ? existing
    : { count: 0, resetAt: nowMs + safeWindow };
  if (current.count >= safeMax) {
    const retryAfterSec = Math.max(1, Math.ceil((Number(current.resetAt || nowMs) - nowMs) / 1000));
    return { ok: false, retryAfterSec };
  }
  current.count += 1;
  rateLimitBuckets.set(bucketKey, current);
  return { ok: true, retryAfterSec: 0 };
}

function enforceRateLimit(res, result, message) {
  if (result.ok) return true;
  res.setHeader("Retry-After", String(result.retryAfterSec));
  json(res, 429, {
    error: message || "Rate limit exceeded.",
    retryAfterSec: result.retryAfterSec
  });
  return false;
}

// ── Sign in with cardano-signer (challenge / verify) ─────────────────────
// Civitas keeps no server-side sessions: the frontend holds the signed-in
// identity, exactly as it does after a browser-wallet connect. These
// endpoints exist so a DRep, SPO or CC member whose keys never touch a
// browser can still prove key control: the server issues a single-use nonce,
// the user signs it offline with cardano-signer, and the server verifies the
// Ed25519 signature, derives the identity from the public key and checks it
// on-chain before telling the frontend who signed in.
const AUTH_NONCE_PREFIX = "civitas";
const AUTH_NONCE_TTL_SEC = 300;
const AUTH_CHALLENGE_RATE_LIMIT_MAX = 30;
const AUTH_VERIFY_RATE_LIMIT_MAX = 10;
const AUTH_RATE_LIMIT_WINDOW_MS = 60_000;
// The Host is echoed into the challenge (the user sees it in the signing
// command), so only a plausible one gets in.
const AUTH_HOST_RE = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/;
const authNonces = new Map(); // nonce -> { payload, expiresAt (ms) }

function issueAuthNonce(domain) {
  const nowMs = Date.now();
  for (const [key, row] of authNonces) {
    if (row.expiresAt <= nowMs) authNonces.delete(key);
  }
  const nonce = crypto.randomBytes(32).toString("base64url");
  const issuedAt = Math.floor(nowMs / 1000);
  const payload = `${AUTH_NONCE_PREFIX}:${domain}:${nonce}:${issuedAt}`;
  authNonces.set(nonce, { payload, expiresAt: nowMs + AUTH_NONCE_TTL_SEC * 1000 });
  return payload;
}

// Consumes a challenge payload: true only for the single request that removes
// it, and only when the stored nonce AND the full payload match (a tampered
// payload matches no row and never burns the real nonce).
function consumeAuthNonce(payload) {
  const parts = String(payload || "").split(":");
  if (parts[0] !== AUTH_NONCE_PREFIX || parts.length < 4) return false;
  const issuedAtStr = parts[parts.length - 1];
  const nonce = parts[parts.length - 2];
  if (!/^\d{1,15}$/.test(issuedAtStr)) return false;
  const issuedAt = Number(issuedAtStr);
  const now = Math.floor(Date.now() / 1000);
  if (issuedAt > now || now - issuedAt > AUTH_NONCE_TTL_SEC) return false;
  const row = authNonces.get(nonce);
  if (!row || row.payload !== payload) return false;
  authNonces.delete(nonce);
  return row.expiresAt > Date.now();
}

function isHexExact(value, length) {
  return typeof value === "string" && value.length === length && /^[0-9a-fA-F]+$/.test(value);
}

// Node verifies Ed25519 from a SubjectPublicKeyInfo; this 12-byte prefix wraps
// a raw 32-byte key into one.
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
function verifyEd25519Raw(signatureHex, publicKeyHex, message) {
  try {
    const key = crypto.createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicKeyHex, "hex")]),
      format: "der",
      type: "spki"
    });
    return crypto.verify(null, Buffer.from(message, "utf8"), key, Buffer.from(signatureHex, "hex"));
  } catch {
    return false;
  }
}

// bech32 (BIP-173) encoder for governance ids, kept local so sign-in never
// depends on the optional frontend codec loaded above.
const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function bech32Polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) chk ^= GEN[i];
    }
  }
  return chk;
}
function bech32Encode(prefix, bytes) {
  const words = [];
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = ((acc << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      words.push((acc >>> bits) & 31);
    }
  }
  if (bits > 0) words.push((acc << (5 - bits)) & 31);
  const chars = [...prefix];
  const hrpExpanded = chars.map((c) => c.charCodeAt(0) >>> 5).concat([0], chars.map((c) => c.charCodeAt(0) & 31));
  const polymod = bech32Polymod(hrpExpanded.concat(words, [0, 0, 0, 0, 0, 0])) ^ 1;
  const checksum = [];
  for (let i = 0; i < 6; i++) checksum.push((polymod >>> (5 * (5 - i))) & 31);
  return `${prefix}1${words.concat(checksum).map((w) => BECH32_CHARSET[w]).join("")}`;
}

// CIP-129 drep1 id: header 0x22 + blake2b-224 of the DRep public key.
function drepIdFromPubKeyHex(publicKeyHex) {
  const hash = blake2b(Buffer.from(publicKeyHex, "hex"), 28);
  return bech32Encode("drep", Buffer.concat([Buffer.from([0x22]), Buffer.from(hash)]));
}

// The 28-byte credential hash a key registers under (what Koios exposes as
// cc_hot_hex for a key-based committee member).
function keyHashHexFromPubKeyHex(publicKeyHex) {
  return Buffer.from(blake2b(Buffer.from(publicKeyHex, "hex"), 28)).toString("hex");
}

// CIP-129 drep1 id for a DRep credential hash (0x22 key, 0x23 script), the
// form the Civitas snapshot names DReps by.
function drepIdFromCredentialHash(hashHex, isScript) {
  return bech32Encode("drep", Buffer.concat([Buffer.from([isScript ? 0x23 : 0x22]), Buffer.from(hashHex, "hex")]));
}

// Turns a survey-reader failure into a response: the index warming up (503),
// a Tessera error (502), anything else 500.
function surveyErrorResponse(res, error, fallback) {
  const status = error?.name === "SurveyIndexError" ? (error.status || 503)
    : error?.name === "TesseraHttpError" ? 502
    : 500;
  if (status === 500) console.error("[surveys]", error?.message || error);
  json(res, status, { error: status === 500 ? fallback : (error?.message || fallback) });
}

// Resolves the on-chain role for a verified public key. Returns
// { ok: true, identity } or { ok: false, status, error }. Throws on a Koios
// failure so the route can answer 503 instead of a false "not a …".
// Registration state of a drep1 id on Koios: { registered, active, hasScript }.
// Throws when Koios is unreachable so callers fail closed instead of treating
// "unknown" as "not registered" (or worse, as registered).
async function lookupDrepRegistration(drepId) {
  const rows = await koiosPost("/drep_info", { _drep_ids: [drepId] });
  const info = Array.isArray(rows) ? rows.find((r) => r && r.drep_id === drepId) || rows[0] || null : null;
  // Newer Koios reports drep_status ("registered" | "retired" | …); older
  // builds a boolean `registered`.
  const registered = info
    ? (typeof info.drep_status === "string" ? info.drep_status === "registered" : info.registered === true)
    : false;
  // The DRep's current metadata anchor (Koios meta_url / meta_hash), so a
  // client can re-state it in a no-change DRep update certificate.
  const anchorUrl = typeof info?.meta_url === "string" ? info.meta_url.trim() : "";
  const anchorHash = typeof info?.meta_hash === "string" ? info.meta_hash.trim().toLowerCase() : "";
  const anchor = anchorUrl && /^[0-9a-f]{64}$/.test(anchorHash) ? { url: anchorUrl, hash: anchorHash } : null;
  return { registered, active: Boolean(info) && info.active !== false, hasScript: info?.has_script === true, anchor };
}

async function resolveAuthIdentity(role, publicKeyHex) {
  if (role === "drep") {
    const drepId = drepIdFromPubKeyHex(publicKeyHex);
    const reg = await lookupDrepRegistration(drepId);
    if (!reg.registered || reg.hasScript) {
      return { ok: false, status: 401, error: "not an active DRep" };
    }
    return { ok: true, identity: { role, publicKeyHex, drepId, active: reg.active } };
  }

  if (role === "spo") {
    // Koios already applies the CIP-151 highest-nonce and revocation rules and
    // returns only the pool's currently valid key with registered: true.
    const rows = await koiosGet(
      `/pool_calidus_keys?calidus_pub_key=eq.${encodeURIComponent(publicKeyHex)}` +
      "&select=pool_id_bech32,calidus_pub_key,calidus_id_bech32,registered,pool_status"
    );
    const row = Array.isArray(rows)
      ? rows.find((r) => String(r?.calidus_pub_key || "").toLowerCase() === publicKeyHex)
      : null;
    if (!row || row.registered !== true || row.pool_status !== "registered") {
      return { ok: false, status: 401, error: "not an active SPO" };
    }
    return { ok: true, identity: { role, publicKeyHex, poolId: row.pool_id_bech32, calidusId: row.calidus_id_bech32 || "" } };
  }

  // CC member: the hot key's credential hash must be an authorized, key-based
  // member of the current committee.
  const hotKeyHashHex = keyHashHexFromPubKeyHex(publicKeyHex);
  const committee = await koiosGet("/committee_info")
    .then((rows) => (Array.isArray(rows) && rows.length > 0 ? rows[0] : null));
  const members = Array.isArray(committee?.members) ? committee.members : [];
  const member = members.find((m) =>
    m &&
    m.status === "authorized" &&
    m.cc_hot_has_script !== true &&
    String(m.cc_hot_hex || "").toLowerCase() === hotKeyHashHex
  );
  if (!member || (!member.cc_hot_id && !member.cc_cold_id)) {
    return { ok: false, status: 401, error: "not an authorized CC member" };
  }
  return {
    ok: true,
    identity: {
      role,
      publicKeyHex,
      ccHotId: member.cc_hot_id || "",
      ccColdId: member.cc_cold_id || "",
      expirationEpoch: member.expiration_epoch ?? null
    }
  };
}

function isBugReportsAuthorized(req, url) {
  if (!BUG_REPORTS_TOKEN) return false;
  const provided = readAdminTokenFromRequest(req, url);
  return tokenEquals(provided, BUG_REPORTS_TOKEN);
}

function isOperationsAuthorized(req, url) {
  if (!OPERATIONS_API_TOKEN) return false;
  const provided = readAdminTokenFromRequest(req, url);
  return tokenEquals(provided, OPERATIONS_API_TOKEN);
}

function titleCase(input) {
  if (!input) return "Unknown";
  const normalized = String(input).replaceAll("_", " ");
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function cleanPlainText(input) {
  if (!input) return "";
  let text = String(input);
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1");
  text = text.replace(/`{1,3}([^`]+)`{1,3}/g, "$1");
  text = text.replace(/^#{1,6}\s+/gm, "");
  text = text.replace(/^\s*[-*+]\s+/gm, "");
  text = text.replace(/^\s*\d+\.\s+/gm, "");
  text = text.replace(/\r/g, "");
  text = text.replace(/\n{3,}/g, "\n\n");
  text = text.replace(/[ \t]{2,}/g, " ");
  return text.trim();
}

function hasVoteRationale(vote) {
  if (!vote || typeof vote !== "object") return false;
  const candidates = [
    vote.anchor_url,
    vote.anchor_hash,
    vote.metadata_url,
    vote.meta_url,
    vote.url
  ];
  return candidates.some((value) => typeof value === "string" && value.trim().length > 0);
}

function getVoteRationaleUrl(vote) {
  if (!vote || typeof vote !== "object") return "";
  const candidates = [vote.anchor_url, vote.metadata_url, vote.meta_url, vote.url];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "";
}

function normalizeVoteRole(value) {
  const raw = String(value || "").toLowerCase();
  if (!raw) return "";
  if (raw.includes("constitutional") || raw.includes("committee")) return "constitutional_committee";
  if (raw.includes("drep")) return "drep";
  if (raw === "spo") return "stake_pool";
  if (raw.includes("stake_pool") || raw.includes("stakepool") || raw.includes("pool")) return "stake_pool";
  return raw.replace(/\s+/g, "_");
}

function normalizeLiteral(value) {
  if (value === null || value === undefined) return "";
  let s = String(value).trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/[- :.]/g, "_");
  while (s.includes("__")) s = s.replace(/__+/g, "_");
  return s;
}

function parseMaybeJsonObject(value) {
  if (!value) return null;
  if (typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    return null;
  }
  return null;
}

function extractPoolTicker(pool) {
  const direct = String(pool?.ticker || pool?.pool_ticker || "").trim();
  if (direct) return direct;
  const meta = parseMaybeJsonObject(pool?.meta_json);
  const fromMeta = String(meta?.ticker || meta?.pool_ticker || "").trim();
  return fromMeta || "";
}

function extractPoolHomepage(pool) {
  const direct = String(pool?.homepage || pool?.pool_homepage || "").trim();
  if (direct) return direct;
  const meta = parseMaybeJsonObject(pool?.meta_json);
  const fromMeta = String(meta?.homepage || meta?.pool_homepage || "").trim();
  return fromMeta || "";
}

function classifySpoDelegationStatus(normalizedLiteralRaw) {
  const normalized = normalizeLiteral(normalizedLiteralRaw);
  if (!normalized) return "Not delegated";
  if (normalized.includes("always_abstain")) return "Always abstain";
  if (normalized.includes("no_confidence")) return "Always no confidence";
  return "Delegated to DRep";
}

function compactProposalInfoForDashboard(proposalInfo) {
  const source = proposalInfo && typeof proposalInfo === "object" ? proposalInfo : {};
  const compact = {};
  for (const [proposalId, info] of Object.entries(source)) {
    const gd = info?.governanceDescription;
    let withdrawalAmountAda = 0;
    if (gd?.tag === "TreasuryWithdrawals" && Array.isArray(gd?.contents?.[0])) {
      const lovelace = gd.contents[0].reduce((s, item) => s + Number(Array.isArray(item) ? item[1] : 0), 0);
      if (lovelace > 0) withdrawalAmountAda = lovelace / 1_000_000;
    }
    compact[proposalId] = {
      actionName: info?.actionName || proposalId,
      governanceType: info?.governanceType || "Unknown",
      outcome: info?.outcome || "Unknown",
      submittedEpoch: Number(info?.submittedEpoch || 0),
      submittedAt: info?.submittedAt || null,
      submittedAtUnix: Number(info?.submittedAtUnix || 0),
      expirationEpoch: Number(info?.expirationEpoch || 0),
      ratifiedEpoch: Number(info?.ratifiedEpoch || 0),
      enactedEpoch: Number(info?.enactedEpoch || 0),
      droppedEpoch: Number(info?.droppedEpoch || 0),
      expiredEpoch: Number(info?.expiredEpoch || 0),
      voteStats: info?.voteStats || {},
      thresholdInfo: info?.thresholdInfo || null,
      nomosModel: info?.nomosModel || null,
      txHash: info?.txHash || null,
      certIndex: info?.certIndex ?? null,
      withdrawalAmountAda: withdrawalAmountAda || null
    };
  }
  return compact;
}

function compactVotesForDashboard(votes) {
  const source = Array.isArray(votes) ? votes : [];
  return source.map((vote) => {
    const txHash = String(vote?.voteTxHash || "").trim().toLowerCase();
    const cachedVotedAt = txHash ? Number(voteTxTimeCache?.[txHash] || 0) : 0;
    const votedAtUnix = Number(vote?.votedAtUnix || 0) || cachedVotedAt || null;
    return {
      proposalId: vote?.proposalId || "",
      vote: vote?.vote || "",
      outcome: vote?.outcome || "",
      voteTxHash: txHash,
      hasRationale: vote?.hasRationale ?? null,
      rationaleUrl: vote?.rationaleUrl || "",
      rationaleBodyLength: Number(vote?.rationaleBodyLength || 0),
      rationaleSectionCount: Number(vote?.rationaleSectionCount || 0),
      responseHours: typeof vote?.responseHours === "number" ? vote.responseHours : null,
      votedAtUnix,
      votedAt: vote?.votedAt || (votedAtUnix ? new Date(votedAtUnix * 1000).toISOString() : null)
    };
  });
}

function epochStartMs(epoch) {
  return (SHELLEY_EPOCH_208_START_UNIX + (Number(epoch) - 208) * CARDANO_EPOCH_SECONDS) * 1000;
}

function epochAtMs(ms) {
  return 208 + Math.floor((Number(ms) / 1000 - SHELLEY_EPOCH_208_START_UNIX) / CARDANO_EPOCH_SECONDS);
}

function icsEscape(value) {
  return String(value || "")
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

// Fold a content line to <=75 OCTETS per RFC 5545, breaking only on whole
// Unicode code points (never mid-character) and prefixing continuation lines
// with a single space. Character-count folding corrupts multi-byte UTF-8 and
// makes Google reject the feed.
function foldIcsLine(line) {
  const input = String(line || "");
  const segments = [];
  let current = "";
  let currentBytes = 0;
  for (const ch of input) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    const limit = segments.length === 0 ? 75 : 74; // continuations carry a leading space
    if (currentBytes + chBytes > limit) {
      segments.push(current);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  segments.push(current);
  return segments.map((seg, i) => (i === 0 ? seg : ` ${seg}`)).join("\r\n");
}

function formatIcsDate(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function stripCalendarText(value) {
  return String(value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function compactCalendarName(value, max = 96) {
  const clean = stripCalendarText(value);
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function calendarVotePercentages(info) {
  const nomosDrep = info?.nomosModel?.drep || null;
  const nomosSpo = info?.nomosModel?.spo || null;
  const threshold = info?.thresholdInfo || {};
  const parts = [];
  const drepRequired = Number(threshold?.drepRequiredPct || 0);
  if (drepRequired > 0) {
    const yesPct = Number(nomosDrep?.yesPct ?? 0);
    parts.push(`DRep ${Number.isFinite(yesPct) ? yesPct.toFixed(2) : "0.00"}%/${drepRequired.toFixed(2)}%`);
  }
  const ccRequired = Number(threshold?.ccRequiredPct || 0);
  if (ccRequired > 0) {
    const stats = info?.voteStats?.constitutional_committee || {};
    const yes = Number(stats?.yes || 0);
    const total = Math.max(Number(stats?.total || 0), 1);
    parts.push(`CC ${((yes / total) * 100).toFixed(2)}%/${ccRequired.toFixed(2)}%`);
  }
  const spoRequired = Number(threshold?.poolRequiredPct || 0);
  if (spoRequired > 0) {
    const yesPct = Number(nomosSpo?.yesPct ?? 0);
    parts.push(`SPO ${Number.isFinite(yesPct) ? yesPct.toFixed(2) : "0.00"}%/${spoRequired.toFixed(2)}%`);
  }
  return parts.length ? parts.join(", ") : "no voting threshold";
}

function isActiveCalendarDrep(drep) {
  const status = String(drep?.status || "").trim().toLowerCase();
  return status !== "expired" && status !== "retired";
}

// ── Intersect Administration API (treasury execution) shared fetch helper ─────
// Read-only, no auth. Retries to ride out intermittent TLS resets on that host.
const TREASURY_ADMIN_HOST = "administration.info.intersectmbo.org";
function treasuryAdminGetOnce(path) {
  return new Promise((resolve) => {
    const https2 = require("https");
    const r = https2.request(
      { hostname: TREASURY_ADMIN_HOST, path, method: "GET",
        headers: { Accept: "application/json", "User-Agent": "civitas-proxy/1.0", Host: TREASURY_ADMIN_HOST } },
      (r2) => {
        const cs = [];
        r2.on("data", (c) => cs.push(c));
        r2.on("end", () => {
          if (r2.statusCode !== 200) { resolve(null); return; }
          try { resolve(JSON.parse(Buffer.concat(cs).toString())); } catch { resolve(null); }
        });
      }
    );
    r.setTimeout(20000, () => { r.destroy(); resolve(null); });
    r.on("error", () => resolve(null));
    r.end();
  });
}
async function treasuryAdminGet(path, tries = 4) {
  for (let i = 0; i < tries; i++) {
    const r = await treasuryAdminGetOnce(path);
    if (r) return r;
    await new Promise((x) => setTimeout(x, 700));
  }
  return null;
}
const adaFromLovelace = (l) => Math.round(Number(l || 0) / 1e6);
// Anchor URLs in the admin API arrive split across array elements — rejoin them.
function joinAnchorUrl(u) {
  if (Array.isArray(u)) return u.join("");
  return String(u || "");
}

function isCalendarNoConfidenceAction(governanceType) {
  return String(governanceType || "").toLowerCase().includes("no confidence");
}

function isCalendarHardForkAction(governanceType) {
  const type = String(governanceType || "").toLowerCase();
  return type.includes("hard fork") || type.includes("hardfork");
}

function isCalendarAlwaysAbstainSpo(spo) {
  const status = String(spo?.delegationStatus || "").toLowerCase();
  const literal = String(spo?.delegatedDrepLiteralRaw || spo?.delegatedDrepLiteral || "").toLowerCase();
  return status.includes("always abstain") || literal.includes("always_abstain");
}

function isCalendarAlwaysNoConfidenceSpo(spo) {
  const status = String(spo?.delegationStatus || "").toLowerCase();
  const literal = String(spo?.delegatedDrepLiteralRaw || spo?.delegatedDrepLiteral || "").toLowerCase();
  return status.includes("always no confidence") || literal.includes("always_no_confidence");
}

function shouldUseCalendarNewSpoFormula(proposalId, submittedEpoch) {
  const transitionAction = "gov_action1pvv5wmjqhwa4u85vu9f4ydmzu2mgt8n7et967ph2urhx53r70xusqnmm525";
  if (String(proposalId || "") === transitionAction) return true;
  const epoch = Number(submittedEpoch);
  return Number.isFinite(epoch) && epoch >= 534;
}

function calendarVoteSlices(stats) {
  const yes = Number(stats?.yes || 0);
  const no = Number(stats?.no || 0);
  const abstain = Number(stats?.abstain || 0);
  const other = Number(stats?.noConfidence || 0) + Number(stats?.other || 0);
  return { yes, no, abstain, other, total: yes + no + abstain + other };
}

function calendarPctPair(currentPct, requiredPct) {
  if (requiredPct === null || requiredPct === undefined) return null;
  const current = Number(currentPct);
  const required = Number(requiredPct);
  if (!Number.isFinite(required)) return null;
  return `${Number.isFinite(current) ? current.toFixed(2) : "0.00"}%/${required.toFixed(2)}%`;
}

function calendarPercentagesFromRow(row) {
  const ccStats = calendarVoteSlices(row?.voteStats?.constitutional_committee || {});
  const ccDen = Math.max(Number(row?.ccEligibleCount || 0), ccStats.total, 1);
  const ccPct = (ccStats.yes / ccDen) * 100;
  const parts = [
    row?.drepRequiredPct != null ? `DRep ${calendarPctPair(row?.drepYesPowerPct, row?.drepRequiredPct)}` : null,
    row?.ccRequiredPct != null ? `CC ${calendarPctPair(ccPct, row?.ccRequiredPct)}` : null,
    row?.spoRequiredPct != null ? `SPO ${calendarPctPair(row?.spoYesPct, row?.spoRequiredPct)}` : null
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : calendarVotePercentages(row);
}

function calendarSupportLines(row) {
  const ccStats = calendarVoteSlices(row?.voteStats?.constitutional_committee || {});
  const ccDen = Math.max(Number(row?.ccEligibleCount || 0), ccStats.total, 1);
  const ccPct = (ccStats.yes / ccDen) * 100;
  return [
    row?.drepRequiredPct != null ? `DRep - ${calendarPctPair(row?.drepYesPowerPct, row?.drepRequiredPct)}` : null,
    row?.ccRequiredPct != null ? `CC - ${calendarPctPair(ccPct, row?.ccRequiredPct)}` : null,
    row?.spoRequiredPct != null ? `SPO - ${calendarPctPair(row?.spoYesPct, row?.spoRequiredPct)}` : null
  ].filter(Boolean);
}

function buildCalendarFallbackVoteStats(snapshotObj) {
  const map = new Map();
  function ensure(proposalId) {
    if (!map.has(proposalId)) {
      map.set(proposalId, {
        drep: { yes: 0, no: 0, abstain: 0, noConfidence: 0, other: 0, total: 0 },
        constitutional_committee: { yes: 0, no: 0, abstain: 0, noConfidence: 0, other: 0, total: 0 },
        stake_pool: { yes: 0, no: 0, abstain: 0, noConfidence: 0, other: 0, total: 0 },
        other: { yes: 0, no: 0, abstain: 0, noConfidence: 0, other: 0, total: 0 }
      });
    }
    return map.get(proposalId);
  }
  const collect = (rows, roleKey) => {
    for (const actor of Array.isArray(rows) ? rows : []) {
      for (const vote of actor.votes || []) {
        const stats = ensure(vote.proposalId)[roleKey];
        const v = String(vote.vote || "").toLowerCase();
        if (v === "yes") stats.yes += 1;
        else if (v === "no") stats.no += 1;
        else if (v === "abstain") stats.abstain += 1;
        else if (v.includes("no_confidence")) stats.noConfidence += 1;
        else stats.other += 1;
        stats.total += 1;
      }
    }
  };
  collect(snapshotObj?.dreps, "drep");
  collect(snapshotObj?.committeeMembers, "constitutional_committee");
  collect(snapshotObj?.spos, "stake_pool");
  return map;
}

function buildCalendarDrepPowerStats(snapshotObj, proposalInfo) {
  const byProposal = new Map();
  const dreps = Array.isArray(snapshotObj?.dreps) ? snapshotObj.dreps : [];
  const specialDreps = snapshotObj?.specialDreps || {};
  const alwaysAbstainId = "drep_always_abstain";
  const alwaysNoConfidenceId = "drep_always_no_confidence";
  const alwaysAbstainPowerAda = Number(specialDreps?.alwaysAbstain?.votingPowerAda || 0);
  const alwaysNoConfidencePowerAda = Number(specialDreps?.alwaysNoConfidence?.votingPowerAda || 0);
  const knownDrepIds = new Set(dreps.map((drep) => drep.id));
  const autoAbstainIds = new Set([alwaysAbstainId]);
  let regularDrepStakeAda = dreps.reduce((sum, drep) => (
    isActiveCalendarDrep(drep) ? sum + Number(drep.votingPowerAda || 0) : sum
  ), 0);
  if (knownDrepIds.has(alwaysAbstainId)) regularDrepStakeAda -= Number(dreps.find((drep) => drep.id === alwaysAbstainId)?.votingPowerAda || 0);
  if (knownDrepIds.has(alwaysNoConfidenceId)) regularDrepStakeAda -= Number(dreps.find((drep) => drep.id === alwaysNoConfidenceId)?.votingPowerAda || 0);

  for (const drep of dreps) {
    const votes = drep.votes || [];
    if (!votes.length) continue;
    const name = String(drep.name || "").toLowerCase();
    const id = String(drep.id || "").toLowerCase();
    const allAbstain = votes.every((vote) => String(vote.vote || "").toLowerCase() === "abstain");
    if ((name.includes("auto") && name.includes("abstain")) ||
        (name.includes("always") && name.includes("abstain")) ||
        (id.includes("always") && id.includes("abstain")) ||
        (id.includes("auto") && id.includes("abstain")) ||
        (allAbstain && (name.includes("abstain") || id.includes("abstain")))) {
      autoAbstainIds.add(drep.id);
    }
  }

  for (const drep of dreps) {
    if (!isActiveCalendarDrep(drep)) continue;
    const vp = Number(drep.votingPowerAda || 0);
    for (const vote of drep.votes || []) {
      const proposalId = vote.proposalId;
      if (!byProposal.has(proposalId)) {
        byProposal.set(proposalId, {
          yesPowerAda: 0, noPowerAda: 0, noConfidencePowerAda: 0,
          abstainActivePowerAda: 0, abstainAutoPowerAda: 0,
          noConfidenceAutoPowerAda: 0, otherPowerAda: 0, votedPowerAda: 0
        });
      }
      const stats = byProposal.get(proposalId);
      const v = String(vote.vote || "").toLowerCase();
      if (v === "yes") stats.yesPowerAda += vp;
      else if (v === "no") stats.noPowerAda += vp;
      else if (v === "abstain") {
        if (autoAbstainIds.has(drep.id)) stats.abstainAutoPowerAda += vp;
        else stats.abstainActivePowerAda += vp;
      } else if (v.includes("no_confidence")) stats.noConfidencePowerAda += vp;
      else stats.otherPowerAda += vp;
      stats.votedPowerAda += vp;
    }
  }
  for (const proposalId of Object.keys(proposalInfo || {})) {
    if (!byProposal.has(proposalId)) {
      byProposal.set(proposalId, {
        yesPowerAda: 0, noPowerAda: 0, noConfidencePowerAda: 0,
        abstainActivePowerAda: 0, abstainAutoPowerAda: 0,
        noConfidenceAutoPowerAda: 0, otherPowerAda: 0, votedPowerAda: 0
      });
    }
    const stats = byProposal.get(proposalId);
    if (alwaysAbstainPowerAda > 0) {
      stats.abstainAutoPowerAda += alwaysAbstainPowerAda;
      stats.votedPowerAda += alwaysAbstainPowerAda;
    }
    if (alwaysNoConfidencePowerAda > 0) stats.noConfidenceAutoPowerAda += alwaysNoConfidencePowerAda;
  }
  return { regularDrepStakeAda: Math.max(regularDrepStakeAda, 0), alwaysNoConfidencePowerAda, byProposal };
}

function buildCalendarSpoPowerStats(snapshotObj, proposalInfo) {
  const byProposal = new Map();
  const proposalIds = Object.keys(proposalInfo || {});
  function ensure(proposalId) {
    if (!byProposal.has(proposalId)) {
      byProposal.set(proposalId, {
        activeYesPowerAda: 0, activeNoPowerAda: 0, activeAbstainPowerAda: 0,
        passiveAlwaysAbstainPowerAda: 0, passiveAlwaysNoConfidencePowerAda: 0, passiveNoVotePowerAda: 0
      });
    }
    return byProposal.get(proposalId);
  }
  for (const spo of Array.isArray(snapshotObj?.spos) ? snapshotObj.spos : []) {
    const vp = Number(spo?.votingPowerAda || 0);
    const votesByProposal = new Map((spo?.votes || []).map((vote) => [String(vote?.proposalId || ""), vote]));
    for (const proposalId of proposalIds) {
      const vote = votesByProposal.get(proposalId);
      const stats = ensure(proposalId);
      if (!vote) {
        if (isCalendarAlwaysAbstainSpo(spo)) stats.passiveAlwaysAbstainPowerAda += vp;
        else if (isCalendarAlwaysNoConfidenceSpo(spo)) stats.passiveAlwaysNoConfidencePowerAda += vp;
        else stats.passiveNoVotePowerAda += vp;
        continue;
      }
      const v = String(vote.vote || "").toLowerCase();
      if (v === "yes") stats.activeYesPowerAda += vp;
      else if (v === "no") stats.activeNoPowerAda += vp;
      else if (v === "abstain") stats.activeAbstainPowerAda += vp;
      else stats.passiveNoVotePowerAda += vp;
    }
  }
  return { byProposal };
}

function buildCalendarActionRows(snapshotObj, proposalInfo) {
  const fallbackVoteStats = buildCalendarFallbackVoteStats(snapshotObj);
  const drepPowerStats = buildCalendarDrepPowerStats(snapshotObj, proposalInfo);
  const spoPowerStats = buildCalendarSpoPowerStats(snapshotObj, proposalInfo);
  const committeeMembers = normalizeCommitteeMembersForApi(snapshotObj?.committeeMembers || [], snapshotObj?.latestEpoch, snapshotObj?.proposalInfo);
  const committeeMinSize = Number(snapshotObj?.thresholdContext?.committeeMinSize || 0);
  const rows = new Map();
  for (const [proposalId, info] of Object.entries(proposalInfo || {})) {
    const directVoteStats = info?.voteStats && Object.keys(info.voteStats).length > 0 ? info.voteStats : null;
    const voteStats = directVoteStats || fallbackVoteStats.get(proposalId) || {};
    const nomosDrep = info?.nomosModel?.drep || null;
    const nomosSpo = info?.nomosModel?.spo || null;
    const useNomosDrep = Boolean(nomosDrep) && (
      Number(nomosDrep?.yesLovelace || 0) > 0 ||
      Number(nomosDrep?.noLovelace || 0) > 0 ||
      Number(nomosDrep?.notVotedLovelace || 0) > 0 ||
      Number(nomosDrep?.activeAbstainLovelace || 0) > 0 ||
      Number(nomosDrep?.noConfidenceLovelace || nomosDrep?.alwaysNoConfidenceLovelace || 0) > 0
    );
    const useNomosSpo = Boolean(nomosSpo) && (
      Number(nomosSpo?.yesLovelace || 0) > 0 ||
      Number(nomosSpo?.noLovelace || 0) > 0 ||
      Number(nomosSpo?.notVotedLovelace || 0) > 0 ||
      Number(nomosSpo?.activeAbstainLovelace || 0) > 0 ||
      Number(nomosSpo?.alwaysAbstainLovelace || 0) > 0
    );
    const powerStats = drepPowerStats.byProposal.get(proposalId) || {};
    const spoStats = spoPowerStats.byProposal.get(proposalId) || {};
    const isNoConfidence = isCalendarNoConfidenceAction(info?.governanceType);
    const totalActiveStakeAda = Number(drepPowerStats.regularDrepStakeAda || 0) + Number(drepPowerStats.alwaysNoConfidencePowerAda || 0);
    const yesTotalAda = isNoConfidence ? Number(powerStats.yesPowerAda || 0) + Number(drepPowerStats.alwaysNoConfidencePowerAda || 0) : Number(powerStats.yesPowerAda || 0);
    const noConfidenceTotalAda = isNoConfidence ? 0 : Number(powerStats.noConfidencePowerAda || 0) + Number(powerStats.noConfidenceAutoPowerAda || 0);
    const noTotalAda = Number(powerStats.noPowerAda || 0);
    const abstainActiveAda = Number(powerStats.abstainActivePowerAda || 0);
    const notVotedAda = Math.max(totalActiveStakeAda - yesTotalAda - noTotalAda - noConfidenceTotalAda - abstainActiveAda, 0);
    const drepOutcomeBaseAda = Math.max(totalActiveStakeAda - abstainActiveAda, 0);
    const drepNoSideAda = noTotalAda + noConfidenceTotalAda + notVotedAda;
    const drepYesPct = useNomosDrep ? Number(nomosDrep?.yesPct || 0) : (drepOutcomeBaseAda > 0 ? (yesTotalAda / drepOutcomeBaseAda) * 100 : null);
    const drepNoPct = useNomosDrep ? Number(nomosDrep?.noPct || 0) : (drepOutcomeBaseAda > 0 ? (drepNoSideAda / drepOutcomeBaseAda) * 100 : null);

    const activeYesAda = Number(spoStats.activeYesPowerAda || 0);
    const activeNoAda = Number(spoStats.activeNoPowerAda || 0);
    const activeAbstainAda = Number(spoStats.activeAbstainPowerAda || 0);
    const passiveAlwaysAbstainAda = Number(spoStats.passiveAlwaysAbstainPowerAda || 0);
    const passiveAlwaysNoConfidenceAda = Number(spoStats.passiveAlwaysNoConfidencePowerAda || 0);
    const passiveNoVoteAda = Number(spoStats.passiveNoVotePowerAda || 0);
    const effectiveTotalAda = Math.max(activeYesAda + activeNoAda + activeAbstainAda + passiveAlwaysAbstainAda + passiveAlwaysNoConfidenceAda + passiveNoVoteAda, 0);
    let spoYesAda = activeYesAda;
    let spoNoAda = activeNoAda;
    let spoAbstainAda = activeAbstainAda;
    let spoOutcomeDenAda = 0;
    if (shouldUseCalendarNewSpoFormula(proposalId, info?.submittedEpoch)) {
      let notVotedCalcAda = passiveNoVoteAda;
      if (isCalendarHardForkAction(info?.governanceType)) {
        spoAbstainAda = activeAbstainAda;
        notVotedCalcAda = passiveNoVoteAda + passiveAlwaysNoConfidenceAda + passiveAlwaysAbstainAda;
      } else if (isNoConfidence) {
        spoYesAda = activeYesAda + passiveAlwaysNoConfidenceAda;
        spoAbstainAda = activeAbstainAda + passiveAlwaysAbstainAda;
      } else {
        spoAbstainAda = activeAbstainAda + passiveAlwaysAbstainAda;
      }
      spoNoAda = activeNoAda + Math.max(notVotedCalcAda, 0);
      spoOutcomeDenAda = Math.max(effectiveTotalAda - spoAbstainAda, 0);
    } else {
      spoNoAda = activeNoAda + passiveAlwaysNoConfidenceAda;
      spoAbstainAda = activeAbstainAda + passiveAlwaysAbstainAda;
      spoOutcomeDenAda = Math.max(activeYesAda + activeNoAda + passiveAlwaysNoConfidenceAda, 0);
    }
    const spoYesPct = useNomosSpo ? Number(nomosSpo?.yesPct || 0) : (spoOutcomeDenAda > 0 ? (spoYesAda / spoOutcomeDenAda) * 100 : null);
    const submittedEpoch = Number(info?.submittedEpoch || 0);
    const activeCommitteeCount = committeeMembers.filter((member) => String(member?.status || "").toLowerCase() === "active").length;
    const ccEligibleFromEpoch = submittedEpoch > 0
      ? committeeMembers.filter((member) => {
          const start = Number(member?.seatStartEpoch || 0);
          const end = Number(member?.expirationEpoch || 0);
          if (start > 0 && submittedEpoch < start) return false;
          if (end > 0 && submittedEpoch > end) return false;
          return true;
        }).length
      : 0;
    rows.set(proposalId, {
      ...info,
      proposalId,
      voteStats,
      drepYesPowerPct: drepYesPct,
      drepNoPowerPct: drepNoPct,
      spoYesPct,
      drepRequiredPct: Number(info?.thresholdInfo?.drepRequiredPct || 0) > 0 ? Number(info.thresholdInfo.drepRequiredPct) : null,
      spoRequiredPct: Number(info?.thresholdInfo?.poolRequiredPct || 0) > 0 ? Number(info.thresholdInfo.poolRequiredPct) : null,
      ccRequiredPct: info?.thresholdInfo?.ccRequiredPct ?? null,
      ccEligibleCount: ccEligibleFromEpoch > 0 ? ccEligibleFromEpoch : (activeCommitteeCount > 0 ? activeCommitteeCount : committeeMinSize)
    });
  }
  return rows;
}

function calendarActionStatus(info) {
  if (!info) return "Unknown";
  if (String(info.outcome || "").toLowerCase() === "pending") return "Active";
  const droppedEpoch = Number(info?.droppedEpoch || 0);
  const expiredEpoch = Number(info?.expiredEpoch || 0);
  const expirationEpoch = Number(info?.expirationEpoch || 0);
  if (droppedEpoch > 0 && expiredEpoch > 0) return expirationEpoch > 0 && droppedEpoch < expirationEpoch ? "Dropped" : "Expired";
  if (droppedEpoch > 0) return expirationEpoch > 0 && droppedEpoch >= expirationEpoch ? "Expired" : "Dropped";
  if (expiredEpoch > 0) return "Expired";
  if (Number(info?.enactedEpoch || 0) > 0) return "Enacted";
  if (Number(info?.ratifiedEpoch || 0) > 0) return "Ratified";
  return String(info.outcome || "Unknown");
}

function isCalendarInfoAction(info) {
  const type = String(info?.governanceType || "").toLowerCase();
  return type.includes("info action") || type === "info";
}

function calendarEventTypesAtEpoch(info, epoch, referenceEpoch) {
  const status = calendarActionStatus(info);
  const submittedEpoch = Number(info?.submittedEpoch || 0);
  const expirationEpoch = Number(info?.expirationEpoch || 0);
  const ratifiedEpoch = Number(info?.ratifiedEpoch || 0);
  const enactedEpoch = Number(info?.enactedEpoch || 0) || (ratifiedEpoch > 0 && !isCalendarInfoAction(info) ? ratifiedEpoch + 1 : 0);
  const droppedEpoch = Number(info?.droppedEpoch || 0);
  const expiredEpoch = Number(info?.expiredEpoch || 0) || (status === "Expired" ? expirationEpoch : 0);
  if (epoch > referenceEpoch) {
    return status === "Active" && expirationEpoch === epoch ? ["expires"] : [];
  }
  const types = [];
  if (submittedEpoch === epoch) types.push("submitted");
  if (expiredEpoch === epoch) types.push("expired");
  if (droppedEpoch === epoch && (!expirationEpoch || droppedEpoch < expirationEpoch)) types.push("dropped");
  if (ratifiedEpoch === epoch) types.push("ratified");
  if (enactedEpoch === epoch) types.push("enacted");
  const terminalEpochs = [ratifiedEpoch, expiredEpoch, droppedEpoch, expirationEpoch].filter((n) => Number.isFinite(n) && n > 0);
  const terminalEpoch = terminalEpochs.length ? Math.min(...terminalEpochs) : 0;
  if (submittedEpoch > 0 && submittedEpoch < epoch && (!terminalEpoch || epoch < terminalEpoch)) types.push("voting");
  return types;
}

function calendarActionLabel(type, info, epoch) {
  const name = compactCalendarName(info?.actionName || "Governance action");
  const pct = calendarPercentagesFromRow(info);
  if (type === "submitted") return `Submitted: ${name}`;
  if (type === "voting") return `Voting: ${name} ${pct}`;
  if (type === "expires") return `Expires: ${name} ${pct}`;
  if (type === "expired") return `Expired: ${name} ${pct}`;
  if (type === "dropped") return `Dropped: ${name} ${pct}`;
  if (type === "ratified") return `Ratified: ${name} ${pct}`;
  if (type === "enacted") return `Enacted: ${name}`;
  return `Epoch ${epoch}: ${name}`;
}

function calendarActionTitle(type, info) {
  const name = compactCalendarName(info?.actionName || "Governance action", 120);
  if (type === "submitted") return `Submitted: ${name}`;
  if (type === "voting") return `Voting: ${name}`;
  if (type === "expires") return `Expires: ${name}`;
  if (type === "expired") return `Expired: ${name}`;
  if (type === "dropped") return `Dropped: ${name}`;
  if (type === "ratified") return `Ratified: ${name}`;
  if (type === "enacted") return `Enacted: ${name}`;
  return name;
}

function buildCivitasActionUrl(baseUrl, proposalId) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  if (!base || !proposalId) return "";
  return `${base}/actions/${encodeURIComponent(proposalId)}`;
}

function buildEpochCalendarIcs(snapshotObj, fromEpoch, toEpoch, options = {}) {
  const referenceEpoch = Number(snapshotObj?.latestEpoch || 0) || epochAtMs(Date.now());
  const scope = String(options?.scope || "").toLowerCase();
  const baseUrl = String(options?.baseUrl || "").replace(/\/+$/, "");
  // Default to a focused, subscribe-friendly window: ~2 months of recent history
  // plus ~1 year ahead. A full-history feed (thousands of events) is rejected by
  // Google's import. "full" scope is available for power users via ?scope=full.
  const fullScope = scope === "full";
  const defaultStart = Math.max(208, referenceEpoch - 12);
  const defaultEnd = referenceEpoch + 73;
  const startEpoch = Math.max(208, Number(fromEpoch || 0) || (fullScope ? 208 : defaultStart));
  const requestedEndEpoch = Number(toEpoch || 0) || (fullScope ? referenceEpoch + 1460 : defaultEnd);
  const maxEpochs = fullScope ? 2500 : 120;
  const endEpoch = Math.max(startEpoch, Math.min(startEpoch + maxEpochs, requestedEndEpoch));
  const proposalInfo = compactProposalInfoForDashboard(snapshotObj?.proposalInfo || {});
  const proposalRows = buildCalendarActionRows(snapshotObj, proposalInfo);
  const stamp = formatIcsDate(Date.now());
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Civitas//Cardano Epoch Calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Civitas Cardano Epoch Boundaries",
    "X-WR-CALDESC:Epoch boundary snapshots with Cardano governance action state"
  ];
  for (let epoch = startEpoch; epoch <= endEpoch; epoch += 1) {
    const startMs = epochStartMs(epoch);
    const endMs = startMs + 15 * 60 * 1000;
    const actions = [];
    for (const [proposalId, info] of Object.entries(proposalInfo)) {
      for (const type of calendarEventTypesAtEpoch(info, epoch, referenceEpoch)) {
        const row = proposalRows.get(proposalId) || info;
        actions.push({
          proposalId,
          type,
          label: calendarActionLabel(type, row, epoch),
          title: calendarActionTitle(type, row),
          supportLines: calendarSupportLines(row),
          actionUrl: buildCivitasActionUrl(baseUrl, proposalId)
        });
      }
    }
    const description = [
      `Epoch ${epoch} boundary.`,
      `Epoch ${epoch - 2} rewards are distributed.`,
      actions.length ? "" : null,
      actions.length ? "Governance action snapshot:" : null,
      ...actions.map((event) => event.title || event.label)
    ].filter((line) => line !== null).join("\n");
    lines.push(
      "BEGIN:VEVENT",
      `UID:civitas-epoch-boundary-${epoch}@civitas`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${formatIcsDate(startMs)}`,
      `DTEND:${formatIcsDate(endMs)}`,
      `SUMMARY:${icsEscape(`Epoch ${epoch} boundary`)}`,
      `DESCRIPTION:${icsEscape(description)}`,
      "END:VEVENT"
    );
    actions.forEach((event, index) => {
      lines.push(
        "BEGIN:VEVENT",
        `UID:${icsEscape(`civitas-epoch-${epoch}-${event.type}-${event.proposalId || index}@civitas`)}`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${formatIcsDate(startMs)}`,
        `DTEND:${formatIcsDate(endMs)}`,
        `SUMMARY:${icsEscape(event.title || event.label)}`,
        `DESCRIPTION:${icsEscape([
          event.title || event.label,
          `Epoch ${epoch}`,
          ...event.supportLines,
          event.actionUrl ? "" : null,
          event.actionUrl ? "Read on Civitas:" : null,
          event.actionUrl || null
        ].filter((line) => line !== null).join("\n"))}`,
        ...(event.actionUrl ? [
          `URL:${icsEscape(event.actionUrl)}`
        ] : []),
        `X-CIVITAS-PROPOSAL-ID:${icsEscape(event.proposalId || "unknown")}`,
        `COMMENT:${icsEscape([
          `Proposal: ${event.proposalId || "unknown"}`,
          event.actionUrl || ""
        ].join("\n"))}`,
        "END:VEVENT"
      );
    });
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldIcsLine).join("\r\n");
}

function detectBlockfrostNetworkFromBaseUrl() {
  const base = String(BLOCKFROST_BASE_URL || "").toLowerCase();
  if (base.includes("mainnet")) return "mainnet";
  if (base.includes("preview")) return "preview";
  if (base.includes("preprod")) return "preprod";
  if (base.includes("testnet")) return "testnet";
  return "unknown";
}

function extractTreasuryPolicyHashFromGovernanceDescription(desc) {
  if (!desc || typeof desc !== "object") return "";
  const tag = String(desc.tag || "").toLowerCase();
  const contents = Array.isArray(desc.contents) ? desc.contents : [];
  const isPolicyHash = (value) => /^[0-9a-f]{56}$/.test(String(value || "").trim().toLowerCase());

  // Known shape A: { tag: "TreasuryWithdrawals", contents: [withdrawals, policyHash] }
  const direct = String(contents[1] || "").trim().toLowerCase();
  if (isPolicyHash(direct)) return direct;

  // Known shape B (current Blockfrost): { contents: [ [withdrawals, policyHash] ] }
  if (tag.includes("treasurywithdrawals") && Array.isArray(contents[0])) {
    const nested = contents[0];
    const nestedDirect = String(nested[1] || "").trim().toLowerCase();
    if (isPolicyHash(nestedDirect)) return nestedDirect;
  }

  // Safe fallback: for TreasuryWithdrawals, last 56-char hex in traversal is typically
  // the policy hash while earlier ones are withdrawal credential script hashes.
  const stack = [desc];
  let lastMatch = "";
  while (stack.length > 0) {
    const current = stack.pop();
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
      continue;
    }
    if (current && typeof current === "object") {
      for (const value of Object.values(current)) stack.push(value);
      continue;
    }
    const s = String(current || "").trim().toLowerCase();
    if (isPolicyHash(s)) {
      if (!tag.includes("treasurywithdrawals")) return s;
      lastMatch = s;
    }
  }
  return lastMatch;
}

function extractConstitutionScriptHashFromGovernanceDescription(desc) {
  if (!desc || typeof desc !== "object") return "";
  const tag = String(desc.tag || "").toLowerCase();
  const contents = Array.isArray(desc.contents) ? desc.contents : [];
  const isPolicyHash = (value) => /^[0-9a-f]{56}$/.test(String(value || "").trim().toLowerCase());

  // Known shape: { tag: "NewConstitution", contents: [prevGovAction, { anchor, script }] }
  const second = contents[1];
  if (second && typeof second === "object") {
    const candidate = String(second.script || "").trim().toLowerCase();
    if (isPolicyHash(candidate)) return candidate;
  }

  // Fallback: scan nested values and return first match for constitution action.
  const stack = [desc];
  while (stack.length > 0) {
    const current = stack.pop();
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
      continue;
    }
    if (current && typeof current === "object") {
      for (const value of Object.values(current)) stack.push(value);
      continue;
    }
    const s = String(current || "").trim().toLowerCase();
    if (!tag.includes("newconstitution")) continue;
    if (isPolicyHash(s)) return s;
  }
  return "";
}

// Query the ACTIVE constitution script hash directly from the ledger via Koios Ogmios.
// This is the authoritative source — it's what the node actually enforces right now,
// regardless of whether the constitution came from a NewConstitutionAction or genesis.
async function fetchActiveConstitutionScriptHash() {
  try {
    const ogmiosUrl = `${KOIOS_BASE_URL}/ogmios`;
    const headers = { "Content-Type": "application/json" };
    if (KOIOS_API_KEY) headers.Authorization = `Bearer ${KOIOS_API_KEY}`;
    const body = JSON.stringify({
      jsonrpc: "2.0",
      method: "queryLedgerState/constitution",
      params: {}
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let response;
    try {
      response = await fetch(ogmiosUrl, { method: "POST", headers, body, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      console.warn("[fetchActiveConstitutionScriptHash] Ogmios HTTP error:", response.status, response.statusText);
      return null;
    }
    const data = await response.json();
    console.log("[fetchActiveConstitutionScriptHash] Raw Ogmios response:", JSON.stringify(data));

    const isHash = (v) => v && /^[0-9a-f]{56}$/i.test(String(v).trim());

    // Try every known Ogmios response shape for queryLedgerState/constitution:
    // Shape A (Ogmios v6 Conway): result.guardrails.hash
    // Shape B (some proxies):     result.script.hash
    // Shape C (nested):           result.guardrails.script.hash
    // Shape D (direct string):    result.guardrails (the hash itself)
    // Shape E (direct string):    result.script     (the hash itself)
    const candidates = [
      data?.result?.guardrails?.hash,
      data?.result?.script?.hash,
      data?.result?.guardrails?.script?.hash,
      typeof data?.result?.guardrails === "string" ? data.result.guardrails : undefined,
      typeof data?.result?.script === "string" ? data.result.script : undefined,
    ];

    for (const candidate of candidates) {
      if (isHash(candidate)) {
        const found = String(candidate).trim().toLowerCase();
        console.log("[fetchActiveConstitutionScriptHash] Found hash:", found);
        return found;
      }
    }

    console.warn("[fetchActiveConstitutionScriptHash] Could not find a valid 56-char hex hash in response. result keys:", Object.keys(data?.result || {}));
    return null;
  } catch (err) {
    console.warn("[fetchActiveConstitutionScriptHash] Exception:", err.message);
    return null;
  }
}

async function findLatestEnactedConstitutionGuardrails() {
  const count = 100;
  const maxPages = 8;
  let page = 1;
  let fallbackLatestAnyStatus = null;
  while (page <= maxPages) {
    const list = await blockfrostGet(`/governance/proposals?count=${count}&page=${page}&order=desc`);
    if (!Array.isArray(list) || list.length === 0) break;
    for (const row of list) {
      const type = String(row?.governance_type || "").toLowerCase();
      if (!type.includes("new_constitution")) continue;
      const proposalId = String(row?.id || "").trim();
      if (!proposalId) continue;
      const detail = await blockfrostGet(`/governance/proposals/${encodeURIComponent(proposalId)}`).catch(() => null);
      if (!detail || typeof detail !== "object") continue;
      const policyHash = extractConstitutionScriptHashFromGovernanceDescription(detail.governance_description);
      if (!policyHash) continue;
      const enactedEpoch = detail?.enacted_epoch ?? row?.enacted_epoch;
      const ratifiedEpoch = detail?.ratified_epoch ?? row?.ratified_epoch;
      const status = enactedEpoch !== null && enactedEpoch !== undefined
        ? "enacted"
        : ratifiedEpoch !== null && ratifiedEpoch !== undefined
          ? "ratified_not_enacted"
          : "submitted";
      const candidate = {
        proposalId,
        policyHash,
        status,
        enactedEpoch: enactedEpoch !== null && enactedEpoch !== undefined ? Number(enactedEpoch) : null,
        ratifiedEpoch: ratifiedEpoch !== null && ratifiedEpoch !== undefined ? Number(ratifiedEpoch) : null,
        txHash: String(detail.tx_hash || "").trim(),
        certIndex: Number(detail.cert_index ?? 0)
      };
      if (!fallbackLatestAnyStatus) fallbackLatestAnyStatus = candidate;
      if (status !== "enacted") continue;
      return {
        ...candidate
      };
    }
    if (list.length < count) break;
    page += 1;
  }
  return fallbackLatestAnyStatus;
}

async function findLatestEnactedTreasuryGuardrails() {
  const count = 100;
  const maxPages = 8;
  let page = 1;
  let fallbackLatestAnyStatus = null;
  while (page <= maxPages) {
    const list = await blockfrostGet(`/governance/proposals?count=${count}&page=${page}&order=desc`);
    if (!Array.isArray(list) || list.length === 0) break;
    for (const row of list) {
      const type = String(row?.governance_type || "").toLowerCase();
      if (!type.includes("treasury_withdrawals")) continue;
      const proposalId = String(row?.id || "").trim();
      if (!proposalId) continue;
      const detail = await blockfrostGet(`/governance/proposals/${encodeURIComponent(proposalId)}`).catch(() => null);
      if (!detail || typeof detail !== "object") continue;
      const policyHash = extractTreasuryPolicyHashFromGovernanceDescription(detail.governance_description);
      if (!policyHash) continue;
      const enactedEpoch = detail?.enacted_epoch ?? row?.enacted_epoch;
      const ratifiedEpoch = detail?.ratified_epoch ?? row?.ratified_epoch;
      const status = enactedEpoch !== null && enactedEpoch !== undefined
        ? "enacted"
        : ratifiedEpoch !== null && ratifiedEpoch !== undefined
          ? "ratified_not_enacted"
          : "submitted";
      const candidate = {
        proposalId,
        policyHash,
        status,
        enactedEpoch: enactedEpoch !== null && enactedEpoch !== undefined ? Number(enactedEpoch) : null,
        ratifiedEpoch: ratifiedEpoch !== null && ratifiedEpoch !== undefined ? Number(ratifiedEpoch) : null,
        txHash: String(detail.tx_hash || "").trim(),
        certIndex: Number(detail.cert_index ?? 0)
      };
      if (!fallbackLatestAnyStatus) fallbackLatestAnyStatus = candidate;
      if (status !== "enacted") continue;
      return {
        ...candidate
      };
    }
    if (list.length < count) break;
    page += 1;
  }
  return fallbackLatestAnyStatus;
}

async function findKoiosTreasuryPolicyHash(proposalId) {
  const safe = encodeURIComponent(String(proposalId || "").trim());
  if (!safe) return "";
  const rows = await koiosGet(`/proposal_info?_proposal_id=eq.${safe}`).catch(() => []);
  if (!Array.isArray(rows) || rows.length === 0) return "";
  const detail = rows[0];
  return extractTreasuryPolicyHashFromGovernanceDescription(detail?.governance_description || null);
}

function compactActorsForDashboard(rows) {
  const source = Array.isArray(rows) ? rows : [];
  return source.map((row) => ({
    ...row,
    votes: compactVotesForDashboard(row?.votes)
  }));
}

function applyRationaleSignalToVote(vote, signal) {
  if (!vote || typeof vote !== "object" || !signal || typeof signal !== "object") return;
  const signalUrl = String(signal.rationaleUrl || signal.meta_url || signal.anchor_url || "").trim();
  const signalHas = Boolean(signal.hasRationale || signalUrl || signal.rationaleHash);
  if (signalHas && vote.hasRationale !== true) vote.hasRationale = true;
  if (signalUrl && !String(vote.rationaleUrl || "").trim()) vote.rationaleUrl = signalUrl;
  if (Number(signal.rationaleBodyLength || 0) > Number(vote.rationaleBodyLength || 0)) {
    vote.rationaleBodyLength = Number(signal.rationaleBodyLength || 0);
  }
  if (Number(signal.rationaleSectionCount || 0) > Number(vote.rationaleSectionCount || 0)) {
    vote.rationaleSectionCount = Number(signal.rationaleSectionCount || 0);
  }
}

async function enrichProposalRationaleSignalsForActors({ proposalId, proposalInfo, dreps, committeeMembers, spos }) {
  const pid = String(proposalId || "").trim();
  if (!pid) return;
  const info = proposalInfo && typeof proposalInfo === "object" ? proposalInfo[pid] : null;
  const txHash = String(info?.txHash || "").trim().toLowerCase();
  const certIndex = Number(info?.certIndex);
  const hasCgovKey = txHash && Number.isInteger(certIndex) && certIndex >= 0;
  const [koiosSignalsByTx, koiosLookup, drepLookup, committeeLookup, spoLookup] = await Promise.all([
    fetchKoiosVoteRationaleSignalsByTx(pid).catch(() => new Map()),
    fetchKoiosVoteRationaleLookup(pid).catch(() => null),
    hasCgovKey ? fetchCgovDrepVoteRationaleLookupForProposal(txHash, certIndex).catch(() => null) : Promise.resolve(null),
    hasCgovKey ? fetchCgovCommitteeVoteRationaleLookupForProposal(txHash, certIndex).catch(() => null) : Promise.resolve(null),
    hasCgovKey ? fetchCgovSpoVoteRationaleLookupForProposal(txHash, certIndex).catch(() => null) : Promise.resolve(null)
  ]);

  const visit = (actors, role) => {
    for (const actor of Array.isArray(actors) ? actors : []) {
      const voterId = String(actor?.id || actor?.koiosVoterId || "").trim();
      for (const vote of Array.isArray(actor?.votes) ? actor.votes : []) {
        if (String(vote?.proposalId || "") !== pid) continue;
        const tx = String(vote?.voteTxHash || "").trim().toLowerCase();
        const pseudoVote = { tx_hash: tx, voter: voterId, voter_role: role };
        applyRationaleSignalToVote(vote, koiosSignalsByTx instanceof Map ? koiosSignalsByTx.get(tx) : null);
        applyRationaleSignalToVote(vote, lookupKoiosVoteRationale(koiosLookup, pseudoVote));
        if (role === "drep") {
          applyRationaleSignalToVote(vote, lookupCgovDrepVoteRationale(drepLookup, voterId, tx));
        } else if (role === "constitutional_committee") {
          applyRationaleSignalToVote(vote, lookupCgovCommitteeVoteRationale(committeeLookup, { tx_hash: tx }, voterId));
        } else if (role === "stake_pool") {
          applyRationaleSignalToVote(vote, lookupCgovSpoVoteRationale(spoLookup, { tx_hash: tx, voter: voterId }));
        }
        const cached = tx ? voteTxRationaleCache[tx] : null;
        applyRationaleSignalToVote(vote, cached);
      }
    }
  };

  visit(dreps, "drep");
  visit(committeeMembers, "constitutional_committee");
  visit(spos, "stake_pool");
}

async function hydrateVoteTimesForActors(rows, proposalInfo) {
  if (!BLOCKFROST_API_KEY) return;
  const source = Array.isArray(rows) ? rows : [];
  if (source.length === 0) return;

  const neededTxHashes = new Set();
  for (const actor of source) {
    for (const vote of Array.isArray(actor?.votes) ? actor.votes : []) {
      const txHash = String(vote?.voteTxHash || "").trim().toLowerCase();
      if (!txHash) continue;
      const hasVotedAt = Number(vote?.votedAtUnix || 0) > 0;
      const hasResponseHours = typeof vote?.responseHours === "number";
      if (hasVotedAt || hasResponseHours) continue;
      if (!voteTxTimeCache[txHash]) neededTxHashes.add(txHash);
    }
  }

  const txHashesToFetch = Array.from(neededTxHashes).slice(0, VOTE_TX_TIME_MAX_LOOKUPS);
  for (let start = 0; start < txHashesToFetch.length; start += SYNC_BATCH_SIZE) {
    const batch = txHashesToFetch.slice(start, start + SYNC_BATCH_SIZE);
    await mapLimit(batch, SYNC_CONCURRENCY, async (txHash) => {
      try {
        const tx = await blockfrostGet(`/txs/${txHash}`);
        voteTxTimeCache[txHash] = Number(tx?.block_time || 0);
      } catch {
        voteTxTimeCache[txHash] = 0;
      }
    });
  }
  if (txHashesToFetch.length > 0) saveVoteTxTimeCache();

  const proposal = proposalInfo && typeof proposalInfo === "object" ? proposalInfo : {};
  for (const actor of source) {
    for (const vote of Array.isArray(actor?.votes) ? actor.votes : []) {
      const txHash = String(vote?.voteTxHash || "").trim().toLowerCase();
      if (!txHash) continue;
      const votedAtUnix = Number(vote?.votedAtUnix || 0) || Number(voteTxTimeCache[txHash] || 0);
      if (votedAtUnix > 0) {
        if (!vote.votedAtUnix) vote.votedAtUnix = votedAtUnix;
        if (!vote.votedAt) vote.votedAt = new Date(votedAtUnix * 1000).toISOString();
      }
      if (typeof vote?.responseHours !== "number" && votedAtUnix > 0) {
        const submittedAtUnix = Number(proposal?.[vote.proposalId]?.submittedAtUnix || 0);
        if (submittedAtUnix > 0 && votedAtUnix >= submittedAtUnix) {
          vote.responseHours = (votedAtUnix - submittedAtUnix) / 3600;
        }
      }
    }
  }
}

async function getCommitteeRowsWithCgovRationaleCached(rows, proposalInfo, cacheKey) {
  const key = String(cacheKey || "").trim();
  if (!key) return enrichCommitteeRowsWithCgovRationale(rows, proposalInfo);
  if (committeeRationaleEnrichCache.key === key && Array.isArray(committeeRationaleEnrichCache.rows)) {
    return committeeRationaleEnrichCache.rows;
  }
  if (committeeRationaleEnrichPromise && committeeRationaleEnrichPromiseKey === key) {
    return committeeRationaleEnrichPromise;
  }
  const task = enrichCommitteeRowsWithCgovRationale(rows, proposalInfo)
    .then((enrichedRows) => {
      committeeRationaleEnrichCache = { key, rows: enrichedRows };
      return enrichedRows;
    })
    .finally(() => {
      if (committeeRationaleEnrichPromise === task) {
        committeeRationaleEnrichPromise = null;
        committeeRationaleEnrichPromiseKey = "";
      }
    });
  committeeRationaleEnrichPromise = task;
  committeeRationaleEnrichPromiseKey = key;
  return task;
}

function triggerCommitteeVoteTimeHydration(rows, proposalInfo, cacheKey) {
  const key = String(cacheKey || "").trim();
  if (committeeVoteTimeHydrationPromise && committeeVoteTimeHydrationKey === key) {
    return committeeVoteTimeHydrationPromise;
  }
  const task = hydrateVoteTimesForActors(rows, proposalInfo)
    .catch(() => null)
    .finally(() => {
      if (committeeVoteTimeHydrationPromise === task) {
        committeeVoteTimeHydrationPromise = null;
        committeeVoteTimeHydrationKey = "";
      }
    });
  committeeVoteTimeHydrationPromise = task;
  committeeVoteTimeHydrationKey = key;
  return task;
}

async function fetchKoiosPoolInfoByIds(poolIds) {
  const ids = Array.from(new Set((Array.isArray(poolIds) ? poolIds : [])
    .map((value) => String(value || "").trim())
    .filter(Boolean)));
  if (ids.length === 0) return new Map();

  const byId = new Map();
  let batchSize = 80;
  for (let i = 0; i < ids.length;) {
    const chunk = ids.slice(i, i + batchSize);
    const resp = await koiosPost("/pool_info", { _pool_bech32_ids: chunk }).catch((error) => {
      if (String(error?.message || "").includes("413") && batchSize > 10) {
        batchSize = Math.max(10, Math.floor(batchSize / 2));
        return null;
      }
      return [];
    });
    if (resp === null) continue;
    if (Array.isArray(resp)) {
      for (const row of resp) {
        const id = String(row?.pool_id_bech32 || "").trim();
        if (id) byId.set(id, row);
      }
    }
    i += chunk.length;
  }
  return byId;
}

function hasKoiosRationale(row) {
  if (!row || typeof row !== "object") return false;
  if (typeof row.meta_url === "string" && row.meta_url.trim()) return true;
  if (typeof row.meta_hash === "string" && row.meta_hash.trim()) return true;
  if (typeof row.anchor_url === "string" && row.anchor_url.trim()) return true;
  if (typeof row.anchor_hash === "string" && row.anchor_hash.trim()) return true;
  if (row.meta_json && typeof row.meta_json === "object") return true;
  return false;
}

function addKoiosVoteLookupEntry(lookup, row) {
  if (!lookup || !row || typeof row !== "object") return;
  const role = normalizeVoteRole(row.voter_role);
  const voterId = String(row.voter_id || row.voter || row.drep_id || row.pool_id || row.cc_hot_id || "").trim();
  const voteTxHash = String(row.vote_tx_hash || row.tx_hash || row.txHash || "").trim().toLowerCase();
  const rationale = {
    hasRationale: hasKoiosRationale(row),
    rationaleUrl: String(row.meta_url || row.anchor_url || "").trim(),
    rationaleHash: String(row.meta_hash || row.anchor_hash || "").trim(),
    koiosVoterId: voterId,
    koiosRole: role
  };
  if (voteTxHash && !lookup.has(`tx:${voteTxHash}`)) {
    lookup.set(`tx:${voteTxHash}`, rationale);
  }
  if (!role || !voterId) return;
  const key = `${role}:${voterId}`.toLowerCase();
  if (lookup.has(key)) return;
  lookup.set(key, rationale);
}

function buildKoiosInFilter(values) {
  const clean = Array.from(new Set((Array.isArray(values) ? values : [])
    .map((v) => String(v || "").trim())
    .filter(Boolean)));
  if (clean.length === 0) return "";
  const joined = clean.map((v) => `"${v.replace(/"/g, '""')}"`).join(",");
  return encodeURIComponent(`in.(${joined})`);
}

function decodeCborValue(buffer, offset = 0) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (offset >= bytes.length) throw new Error("CBOR decode overflow");
  const first = bytes[offset++];
  const major = first >> 5;
  const additional = first & 31;
  function readLength() {
    if (additional < 24) return additional;
    if (additional === 24) return bytes[offset++];
    if (additional === 25) {
      const value = bytes.readUInt16BE(offset);
      offset += 2;
      return value;
    }
    if (additional === 26) {
      const value = bytes.readUInt32BE(offset);
      offset += 4;
      return value;
    }
    if (additional === 27) {
      const value = Number(bytes.readBigUInt64BE(offset));
      offset += 8;
      return value;
    }
    throw new Error("Unsupported indefinite CBOR length");
  }
  if (major === 0) return { value: readLength(), offset };
  if (major === 1) return { value: -1 - readLength(), offset };
  if (major === 2) {
    const length = readLength();
    const value = bytes.subarray(offset, offset + length);
    offset += length;
    return { value, offset };
  }
  if (major === 3) {
    const length = readLength();
    const value = bytes.subarray(offset, offset + length).toString("utf8");
    offset += length;
    return { value, offset };
  }
  if (major === 4) {
    const length = readLength();
    const value = [];
    for (let i = 0; i < length; i += 1) {
      const decoded = decodeCborValue(bytes, offset);
      value.push(decoded.value);
      offset = decoded.offset;
    }
    return { value, offset };
  }
  if (major === 5) {
    const length = readLength();
    const value = new Map();
    for (let i = 0; i < length; i += 1) {
      const keyDecoded = decodeCborValue(bytes, offset);
      offset = keyDecoded.offset;
      const valueDecoded = decodeCborValue(bytes, offset);
      offset = valueDecoded.offset;
      value.set(keyDecoded.value, valueDecoded.value);
    }
    return { value, offset };
  }
  if (major === 6) {
    readLength();
    return decodeCborValue(bytes, offset);
  }
  if (major === 7) {
    if (additional === 20) return { value: false, offset };
    if (additional === 21) return { value: true, offset };
    if (additional === 22 || additional === 23) return { value: null, offset };
    if (additional === 24) return { value: bytes[offset++], offset };
    if (additional === 25) {
      offset += 2;
      return { value: null, offset };
    }
    if (additional === 26) {
      const value = bytes.readFloatBE(offset);
      offset += 4;
      return { value, offset };
    }
    if (additional === 27) {
      const value = bytes.readDoubleBE(offset);
      offset += 8;
      return { value, offset };
    }
  }
  throw new Error("Unsupported CBOR value");
}

function cborGovActionKeyMatches(value, targetTxHash, targetCertIndex) {
  const targetHash = String(targetTxHash || "").trim().toLowerCase();
  const targetIndex = Number(targetCertIndex);
  if (!targetHash || !Number.isInteger(targetIndex)) return false;
  if (!Array.isArray(value) || value.length < 2) return false;
  const hash = Buffer.isBuffer(value[0]) ? value[0].toString("hex") : "";
  const index = Number(value[1]);
  return hash === targetHash && index === targetIndex;
}

function extractVoteAnchorUrlsFromTxCbor(cborHex, targetTxHash = "", targetCertIndex = null) {
  const hex = String(cborHex || "").trim();
  if (!hex) return [];
  const decoded = decodeCborValue(Buffer.from(hex, "hex")).value;
  const body = Array.isArray(decoded) ? decoded[0] : decoded instanceof Map ? decoded : null;
  if (!(body instanceof Map)) return [];
  const votingProcedures = body.get(19);
  if (!(votingProcedures instanceof Map)) return [];
  const urls = [];
  for (const govActions of votingProcedures.values()) {
    if (!(govActions instanceof Map)) continue;
    for (const [govActionKey, procedure] of govActions.entries()) {
      if (targetTxHash && !cborGovActionKeyMatches(govActionKey, targetTxHash, targetCertIndex)) continue;
      const anchor = Array.isArray(procedure) ? procedure[1] : null;
      if (!Array.isArray(anchor)) continue;
      const url = String(anchor[0] || "").trim();
      if (url) urls.push(url);
    }
  }
  return Array.from(new Set(urls));
}

async function fetchKoiosVoteRationaleLookup(proposalId) {
  const lookup = new Map();
  const limit = 1000;
  const maxRows = 10000;
  let offset = 0;
  let sourceError = false;
  while (offset < maxRows) {
    const query =
      `/vote_list?proposal_id=eq.${encodeURIComponent(proposalId)}` +
      `&order=block_time.desc&limit=${limit}&offset=${offset}`;
    let rows = [];
    try {
      rows = await koiosGet(query);
    } catch {
      sourceError = true;
      break;
    }
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const row of rows) {
      addKoiosVoteLookupEntry(lookup, row);
    }
    if (rows.length < limit) break;
    offset += rows.length;
  }
  if (sourceError && lookup.size === 0) {
    lookup.__unresolved = true;
  }
  return lookup;
}

async function fetchKoiosVoteRationaleSignalsByTx(proposalId, debugStats = null) {
  const out = new Map();
  const pid = String(proposalId || "").trim();
  if (!pid) return out;
  const limit = 1000;
  const maxRows = 10000;
  async function fetchRows(offset, direct = false) {
    const query =
      `/vote_list?proposal_id=eq.${encodeURIComponent(pid)}` +
      `&order=block_time.desc&limit=${limit}&offset=${offset}`;
    if (!direct) return koiosGet(query).catch((error) => {
      if (debugStats) debugStats.koiosError = error?.message || String(error || "Koios request failed");
      return [];
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), KOIOS_REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(`https://api.koios.rest/api/v1${query}`, {
        headers: {
          "Accept": "application/json",
          "Content-Type": "application/json"
        },
        signal: controller.signal
      });
      if (debugStats) debugStats.directStatus = response.status;
      if (!response.ok) {
        if (debugStats) debugStats.directError = await response.text().catch(() => "");
        return [];
      }
      return await response.json();
    } catch (error) {
      if (debugStats) debugStats.directError = error?.message || String(error || "Direct Koios request failed");
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
  async function collect(direct = false) {
    let offset = 0;
    while (offset < maxRows) {
      const rows = await fetchRows(offset, direct);
      if (debugStats) {
        const key = direct ? "directRows" : "koiosRows";
        debugStats[key] = Number(debugStats[key] || 0) + (Array.isArray(rows) ? rows.length : 0);
      }
      if (!Array.isArray(rows) || rows.length === 0) break;
      for (const row of rows) {
        const tx = String(row?.vote_tx_hash || row?.tx_hash || row?.txHash || "").trim().toLowerCase();
        if (!tx) continue;
        const rationaleUrl = String(row?.meta_url || row?.anchor_url || row?.metadata_url || row?.url || "").trim();
        const rationaleHash = String(row?.meta_hash || row?.anchor_hash || "").trim();
        const metaPayload = row?.meta_json && typeof row.meta_json === "object" ? row.meta_json : null;
        const hasRationale = Boolean(rationaleUrl || rationaleHash || metaPayload);
        const existing = out.get(tx);
        if (existing && (existing.hasRationale || !hasRationale)) continue;
        out.set(tx, {
          hasRationale,
          rationaleUrl,
          rationaleHash,
          rationaleText: metaPayload ? pickRationaleText(metaPayload) : "",
          rationaleSections: metaPayload ? extractRationaleSections(metaPayload) : []
        });
      }
      if (rows.length < limit) break;
      offset += rows.length;
    }
  }
  await collect(true);
  const hasRationaleSignal = Array.from(out.values()).some((signal) =>
    Boolean(signal?.hasRationale || signal?.rationaleUrl || signal?.rationaleHash));
  if (!hasRationaleSignal) {
    await collect(false);
  }
  if (debugStats) debugStats.outputRows = out.size;
  return out;
}

async function fetchKoiosVotingSummariesByProposalIds(proposalIds) {
  const out = new Map();
  const filter = buildKoiosInFilter(proposalIds);
  if (!filter) return out;
  const rows = await koiosGet(`/proposal_voting_summary?_proposal_id=${filter}`).catch(() => []);
  for (const row of Array.isArray(rows) ? rows : []) {
    const proposalId = String(row?._proposal_id || row?.proposal_id || "").trim();
    if (!proposalId || out.has(proposalId)) continue;
    out.set(proposalId, row);
  }
  return out;
}

async function fetchKoiosVoteRationaleLookupsForProposals(proposalIds) {
  const ids = Array.from(new Set((Array.isArray(proposalIds) ? proposalIds : [])
    .map((v) => String(v || "").trim())
    .filter(Boolean)));
  const lookups = new Map(ids.map((id) => [id, new Map()]));
  if (ids.length === 0) return lookups;
  const filter = buildKoiosInFilter(ids);
  if (!filter) return lookups;
  const limit = 1000;
  const maxRows = 10000;
  let offset = 0;
  let unresolved = false;
  while (offset < maxRows) {
    const query = `/vote_list?proposal_id=${filter}&order=block_time.desc&limit=${limit}&offset=${offset}`;
    let rows = [];
    try {
      rows = await koiosGet(query);
    } catch {
      unresolved = true;
      break;
    }
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const row of rows) {
      const proposalId = String(row?.proposal_id || row?._proposal_id || "").trim();
      if (!proposalId || !lookups.has(proposalId)) continue;
      addKoiosVoteLookupEntry(lookups.get(proposalId), row);
    }
    if (rows.length < limit) break;
    offset += rows.length;
  }
  if (unresolved) {
    for (const id of ids) {
      const lookup = lookups.get(id);
      if (lookup && lookup.size === 0) lookup.__unresolved = true;
    }
  }
  return lookups;
}

async function fetchKoiosSpoVoteRationaleLookupsForProposals(proposalIds) {
  const ids = Array.from(new Set((Array.isArray(proposalIds) ? proposalIds : [])
    .map((v) => String(v || "").trim())
    .filter(Boolean)));
  const lookups = new Map(ids.map((id) => [id, new Map()]));
  if (ids.length === 0) return lookups;
  const filter = buildKoiosInFilter(ids);
  if (!filter) return lookups;
  const limit = 1000;
  const maxRows = 50000;
  let offset = 0;
  let unresolved = false;
  while (offset < maxRows) {
    const query =
      `/vote_list?voter_role=eq.${encodeURIComponent("SPO")}` +
      `&proposal_id=${filter}&order=block_time.desc&limit=${limit}&offset=${offset}`;
    let rows = [];
    try {
      rows = await koiosGet(query);
    } catch {
      unresolved = true;
      break;
    }
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const row of rows) {
      const proposalId = String(row?.proposal_id || row?._proposal_id || "").trim();
      if (!proposalId || !lookups.has(proposalId)) continue;
      addKoiosVoteLookupEntry(lookups.get(proposalId), row);
    }
    if (rows.length < limit) break;
    offset += rows.length;
  }
  if (unresolved) {
    for (const id of ids) {
      const lookup = lookups.get(id);
      if (lookup && lookup.size === 0) lookup.__unresolved = true;
    }
  }
  return lookups;
}

async function fetchCgovProposalDetails(hashAndIndex) {
  const key = String(hashAndIndex || "").trim();
  if (!key) return null;
  if (cgovProposalDetailCache.has(key)) return cgovProposalDetailCache.get(key) || null;
  const url = `${CGOV_PROPOSAL_API_BASE}/${encodeURIComponent(key)}`;
  const text = await fetchTextWithTimeout(url, 12000);
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    const payload = parsed && typeof parsed === "object" ? parsed : null;
    cgovProposalDetailCache.set(key, payload);
    return payload;
  } catch {
    return null;
  }
}

async function fetchCgovSpoVoteRationaleLookupForProposal(txHash, certIndex) {
  const tx = String(txHash || "").trim().toLowerCase();
  const idx = Number(certIndex);
  if (!tx || !Number.isInteger(idx) || idx < 0) return null;
  const key = `${tx}:${idx}`;
  if (cgovSpoRationaleLookupCache.has(key)) return cgovSpoRationaleLookupCache.get(key) || null;
  const payload = await fetchCgovProposalDetails(key).catch(() => null);
  const lookup = new Map();
  for (const vote of Array.isArray(payload?.votes) ? payload.votes : []) {
    const voterType = String(vote?.voterType || "").trim().toLowerCase();
    if (voterType !== "spo") continue;
    const voterId = String(vote?.voterId || "").trim().toLowerCase();
    const txHashVote = String(vote?.txHash || "").trim().toLowerCase();
    if (!voterId || !txHashVote) continue;
    const rationaleUrl = String(vote?.anchorUrl || "").trim();
    const rationaleText = String(vote?.rationale || "").trim();
    const entry = {
      hasRationale: Boolean(rationaleUrl || rationaleText),
      rationaleUrl
    };
    lookup.set(`voter:${voterId}:tx:${txHashVote}`, entry);
    if (!lookup.has(`tx:${txHashVote}`)) lookup.set(`tx:${txHashVote}`, entry);
  }
  cgovSpoRationaleLookupCache.set(key, lookup);
  return lookup;
}

async function fetchCgovDrepVoteRationaleLookupForProposal(txHash, certIndex) {
  const tx = String(txHash || "").trim().toLowerCase();
  const idx = Number(certIndex);
  if (!tx || !Number.isInteger(idx) || idx < 0) return null;
  const key = `${tx}:${idx}`;
  if (cgovDrepRationaleLookupCache.has(key)) return cgovDrepRationaleLookupCache.get(key) || null;
  const payload = await fetchCgovProposalDetails(key).catch(() => null);
  const lookup = new Map();
  for (const vote of Array.isArray(payload?.votes) ? payload.votes : []) {
    const voterType = String(vote?.voterType || "").trim().toLowerCase();
    if (voterType !== "drep") continue;
    const voterId = String(vote?.voterId || "").trim().toLowerCase();
    const txHashVote = String(vote?.txHash || "").trim().toLowerCase();
    const rationaleUrl = String(vote?.anchorUrl || "").trim();
    const rationaleRaw = String(vote?.rationale || "").trim();
    let rationaleText = cleanPlainText(rationaleRaw);
    if (rationaleRaw.startsWith("{") || rationaleRaw.startsWith("[")) {
      try {
        const parsed = JSON.parse(rationaleRaw);
        const parsedText = pickRationaleText(parsed);
        if (parsedText) rationaleText = parsedText;
      } catch {
        // Keep plain-text fallback.
      }
    }
    const entry = {
      hasRationale: Boolean(rationaleUrl || rationaleText),
      rationaleUrl,
      rationaleText,
      voteTxHash: txHashVote
    };
    if (voterId && txHashVote) lookup.set(`voter:${voterId}:tx:${txHashVote}`, entry);
    if (voterId && !lookup.has(`voter:${voterId}`)) lookup.set(`voter:${voterId}`, entry);
    if (txHashVote) lookup.set(`tx:${txHashVote}`, entry);
  }
  cgovDrepRationaleLookupCache.set(key, lookup);
  return lookup;
}

function lookupCgovDrepVoteRationale(lookup, voterId = "", voteTxHash = "") {
  if (!(lookup instanceof Map)) return null;
  const voter = String(voterId || "").trim().toLowerCase();
  const txHash = String(voteTxHash || "").trim().toLowerCase();
  if (voter && txHash) {
    const byBoth = lookup.get(`voter:${voter}:tx:${txHash}`);
    if (byBoth) return byBoth;
  }
  if (voter) {
    const byVoter = lookup.get(`voter:${voter}`);
    if (byVoter) return byVoter;
  }
  if (txHash) {
    const byTx = lookup.get(`tx:${txHash}`);
    if (byTx) return byTx;
  }
  return null;
}

async function warmDrepRationaleCacheFromSnapshot(sourceSnapshot = snapshot) {
  if (drepRationaleWarmState.running) return;
  drepRationaleWarmState.running = true;
  drepRationaleWarmState.lastStartedAt = new Date().toISOString();
  drepRationaleWarmState.lastError = null;
  drepRationaleWarmState.scannedProposals = 0;
  drepRationaleWarmState.updatedVotes = 0;
  try {
    const dreps = Array.isArray(sourceSnapshot?.dreps) ? sourceSnapshot.dreps : [];
    const proposalInfo = sourceSnapshot?.proposalInfo && typeof sourceSnapshot.proposalInfo === "object"
      ? sourceSnapshot.proposalInfo
      : {};
    const votesByProposal = new Map();
    for (const drep of dreps) {
      const drepId = String(drep?.id || "").trim();
      if (!drepId) continue;
      for (const vote of Array.isArray(drep?.votes) ? drep.votes : []) {
        const proposalId = String(vote?.proposalId || "").trim();
        const voteTxHash = String(vote?.voteTxHash || "").trim().toLowerCase();
        if (!proposalId) continue;
        if (!votesByProposal.has(proposalId)) votesByProposal.set(proposalId, []);
        votesByProposal.get(proposalId).push({ drepId, voteTxHash });
      }
    }
    drepRationaleWarmState.scannedProposals = votesByProposal.size;
    for (const [proposalId, voters] of votesByProposal.entries()) {
      const info = proposalInfo?.[proposalId];
      const proposalTxHash = String(info?.txHash || "").trim().toLowerCase();
      const proposalCertIndex = Number(info?.certIndex);
      if (!proposalTxHash || !Number.isInteger(proposalCertIndex) || proposalCertIndex < 0) continue;
      const lookup = await fetchCgovDrepVoteRationaleLookupForProposal(proposalTxHash, proposalCertIndex).catch(() => null);
      for (const voter of voters) {
        const matched = lookupCgovDrepVoteRationale(lookup, voter.drepId, voter.voteTxHash);
        if (!matched || typeof matched !== "object") continue;
        const rationaleUrl = String(matched.rationaleUrl || "").trim();
        const rationaleText = cleanPlainText(String(matched.rationaleText || "").trim());
        if (!rationaleUrl && !rationaleText) continue;
        const proposalVoterKey = `${proposalId}|${String(voter.drepId || "").trim().toLowerCase()}`;
        drepRationaleByProposalVoter.set(proposalVoterKey, {
          hasRationale: true,
          rationaleUrl,
          rationaleText
        });
        const txKey = String(voter.voteTxHash || matched.voteTxHash || "").trim().toLowerCase();
        if (txKey) {
          voteTxRationaleCache[txKey] = {
            ...(voteTxRationaleCache[txKey] && typeof voteTxRationaleCache[txKey] === "object"
              ? voteTxRationaleCache[txKey]
              : {}),
            hasRationale: true,
            rationaleUrl: rationaleUrl || String(voteTxRationaleCache[txKey]?.rationaleUrl || ""),
            rationaleText: rationaleText || String(voteTxRationaleCache[txKey]?.rationaleText || ""),
            fetchedAt: Date.now()
          };
        }
        drepRationaleWarmState.updatedVotes += 1;
      }
    }
    if (drepRationaleWarmState.updatedVotes > 0) {
      saveVoteTxRationaleCache();
    }
    drepRationaleWarmState.lastCompletedAt = new Date().toISOString();
  } catch (error) {
    drepRationaleWarmState.lastError = error?.message || String(error);
  } finally {
    drepRationaleWarmState.running = false;
  }
}

function extractCommitteeRationaleLengthSignals(rawRationale) {
  let payload = rawRationale;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      payload = null;
    }
  }
  if (!payload || typeof payload !== "object") {
    return { bodyLength: 0, sectionCount: 0 };
  }
  const body = payload?.body && typeof payload.body === "object" ? payload.body : payload;
  const sections = [
    String(body?.rationaleStatement || "").trim(),
    String(body?.precedentDiscussion || "").trim(),
    String(body?.counterargumentDiscussion || "").trim(),
    String(body?.conclusion || "").trim(),
    String(body?.comment || "").trim()
  ].filter(Boolean);
  const bodyLength = sections.reduce((sum, text) => sum + text.length, 0);
  return {
    bodyLength,
    sectionCount: sections.length
  };
}

async function fetchCgovCommitteeVoteRationaleLookupForProposal(txHash, certIndex) {
  const tx = String(txHash || "").trim().toLowerCase();
  const idx = Number(certIndex);
  if (!tx || !Number.isInteger(idx) || idx < 0) return null;
  const key = `${tx}:${idx}`;
  if (cgovCommitteeRationaleLookupCache.has(key)) return cgovCommitteeRationaleLookupCache.get(key) || null;
  const payload = await fetchCgovProposalDetails(key).catch(() => null);
  const lookup = new Map();
  const ccVotes = [
    ...(Array.isArray(payload?.ccVotes) ? payload.ccVotes : []),
    ...(Array.isArray(payload?.votes) ? payload.votes : [])
  ];
  for (const vote of ccVotes) {
    const voterType = String(vote?.voterType || "").trim().toLowerCase();
    if (voterType !== "cc" && voterType !== "committee" && voterType !== "constitutional_committee") continue;
    const voterId = String(vote?.voterId || "").trim().toLowerCase();
    const txHashVote = String(vote?.txHash || "").trim().toLowerCase();
    if (!txHashVote) continue;
    const rationaleUrl = String(vote?.anchorUrl || "").trim();
    const rationaleText = String(vote?.rationale || "").trim();
    const rationaleSignal = extractCommitteeRationaleLengthSignals(vote?.rationale);
    const entry = {
      hasRationale: Boolean(rationaleUrl || rationaleText),
      rationaleUrl,
      rationaleBodyLength: Number(rationaleSignal.bodyLength || 0),
      rationaleSectionCount: Number(rationaleSignal.sectionCount || 0)
    };
    if (voterId && txHashVote) lookup.set(`voter:${voterId}:tx:${txHashVote}`, entry);
    if (voterId && !lookup.has(`voter:${voterId}`)) lookup.set(`voter:${voterId}`, entry);
    lookup.set(`tx:${txHashVote}`, entry);
  }
  cgovCommitteeRationaleLookupCache.set(key, lookup);
  return lookup;
}

function lookupCgovCommitteeVoteRationale(lookup, vote, voterCredential = "") {
  if (!(lookup instanceof Map) || !vote || typeof vote !== "object") return null;
  const voterId = String(voterCredential || "").trim().toLowerCase();
  const txHash = String(vote.tx_hash || "").trim().toLowerCase();
  if (voterId && txHash) {
    const byBoth = lookup.get(`voter:${voterId}:tx:${txHash}`);
    if (byBoth) return byBoth;
  }
  if (voterId) {
    const byVoter = lookup.get(`voter:${voterId}`);
    if (byVoter) return byVoter;
  }
  if (!txHash) return null;
  return lookup.get(`tx:${txHash}`) || null;
}

function lookupCgovSpoVoteRationale(lookup, vote) {
  if (!(lookup instanceof Map) || !vote || typeof vote !== "object") return null;
  const voter = String(vote.voter || "").trim().toLowerCase();
  const txHash = String(vote.tx_hash || "").trim().toLowerCase();
  if (voter && txHash) {
    const byBoth = lookup.get(`voter:${voter}:tx:${txHash}`);
    if (byBoth) return byBoth;
  }
  if (txHash) {
    const byTx = lookup.get(`tx:${txHash}`);
    if (byTx) return byTx;
  }
  return null;
}

async function fetchCgovVoteRationaleSignalsByTx(proposalId, debugStats = null) {
  const out = new Map();
  const pid = String(proposalId || "").trim();
  const info = snapshot?.proposalInfo && typeof snapshot.proposalInfo === "object"
    ? snapshot.proposalInfo[pid]
    : null;
  const proposalTxHash = String(info?.txHash || "").trim().toLowerCase();
  const proposalCertIndex = Number(info?.certIndex);
  if (!proposalTxHash || !Number.isInteger(proposalCertIndex) || proposalCertIndex < 0) {
    if (debugStats) debugStats.cgovSkipped = "missing proposal tx hash or cert index";
    return out;
  }

  function mergeLookup(lookup, source) {
    if (!(lookup instanceof Map)) return;
    for (const [key, signal] of lookup.entries()) {
      if (!String(key || "").startsWith("tx:")) continue;
      const tx = String(key).slice(3).trim().toLowerCase();
      if (!tx || !signal || typeof signal !== "object") continue;
      const rationaleUrl = String(signal.rationaleUrl || "").trim();
      const rationaleHash = String(signal.rationaleHash || "").trim();
      const hasRationale = Boolean(signal.hasRationale || rationaleUrl || rationaleHash || signal.rationaleText);
      if (!hasRationale) continue;
      const existing = out.get(tx);
      if (existing?.hasRationale && existing?.rationaleUrl) continue;
      out.set(tx, {
        hasRationale: true,
        rationaleUrl,
        rationaleHash,
        rationaleText: String(signal.rationaleText || ""),
        rationaleSections: Array.isArray(signal.rationaleSections) ? signal.rationaleSections : [],
        source
      });
    }
  }

  const [drepLookup, committeeLookup, spoLookup] = await Promise.all([
    fetchCgovDrepVoteRationaleLookupForProposal(proposalTxHash, proposalCertIndex).catch((error) => {
      if (debugStats) debugStats.cgovDrepError = error?.message || String(error || "cgov DRep lookup failed");
      return null;
    }),
    fetchCgovCommitteeVoteRationaleLookupForProposal(proposalTxHash, proposalCertIndex).catch((error) => {
      if (debugStats) debugStats.cgovCommitteeError = error?.message || String(error || "cgov committee lookup failed");
      return null;
    }),
    fetchCgovSpoVoteRationaleLookupForProposal(proposalTxHash, proposalCertIndex).catch((error) => {
      if (debugStats) debugStats.cgovSpoError = error?.message || String(error || "cgov SPO lookup failed");
      return null;
    })
  ]);
  mergeLookup(drepLookup, "cgov-drep");
  mergeLookup(committeeLookup, "cgov-committee");
  mergeLookup(spoLookup, "cgov-spo");
  if (debugStats) debugStats.cgovRows = out.size;
  return out;
}

async function fetchBlockfrostVoteRationaleSignalsByTx(proposalId, debugStats = null) {
  const out = new Map();
  const pid = String(proposalId || "").trim();
  if (!pid || !BLOCKFROST_API_KEY) {
    if (debugStats) debugStats.blockfrostSkipped = !pid ? "missing proposal id" : "missing Blockfrost key";
    return out;
  }
  const proposalInfo = snapshot?.proposalInfo && typeof snapshot.proposalInfo === "object"
    ? snapshot.proposalInfo[pid]
    : null;
  const proposalTxHash = String(proposalInfo?.txHash || "").trim().toLowerCase();
  const proposalCertIndex = Number(proposalInfo?.certIndex);
  if (!proposalTxHash || !Number.isInteger(proposalCertIndex) || proposalCertIndex < 0) {
    if (debugStats) debugStats.blockfrostSkipped = "missing proposal tx hash or cert index";
    return out;
  }
  const votes = [];
  for (let page = 1; page <= 20; page += 1) {
    const rows = await blockfrostGet(`/governance/proposals/${encodeURIComponent(pid)}/votes?count=100&page=${page}&order=desc`)
      .catch((error) => {
        if (debugStats) debugStats.blockfrostVotesError = error?.message || String(error || "Blockfrost votes request failed");
        return [];
      });
    if (!Array.isArray(rows) || rows.length === 0) break;
    votes.push(...rows);
    if (rows.length < 100) break;
  }
  if (debugStats) debugStats.blockfrostVoteRows = votes.length;
  const txHashes = Array.from(new Set(votes
    .map((vote) => String(vote?.tx_hash || vote?.vote_tx_hash || vote?.txHash || "").trim().toLowerCase())
    .filter(Boolean)));
  let resolved = 0;
  for (let i = 0; i < txHashes.length; i += 4) {
    const chunk = txHashes.slice(i, i + 4);
    const entries = await Promise.all(chunk.map(async (txHash) => {
      const tx = await blockfrostGet(`/txs/${encodeURIComponent(txHash)}/cbor`).catch((error) => {
        if (debugStats) debugStats.blockfrostCborError = error?.message || String(error || "Blockfrost CBOR request failed");
        return null;
      });
      const cborHex = String(tx?.cbor || tx?.tx_cbor || tx?.cbor_hex || "").trim();
      const urls = extractVoteAnchorUrlsFromTxCbor(cborHex, proposalTxHash, proposalCertIndex);
      return [txHash, urls[0] || ""];
    }));
    for (const [txHash, rationaleUrl] of entries) {
      if (!txHash || !rationaleUrl) continue;
      resolved += 1;
      out.set(txHash, {
        hasRationale: true,
        rationaleUrl,
        rationaleHash: "",
        source: "blockfrost-cbor"
      });
    }
  }
  if (debugStats) debugStats.blockfrostResolvedRows = resolved;
  return out;
}

function resolveRationalePresence(vote, koiosVote, koiosLookup) {
  if (hasVoteRationale(vote)) return true;
  if (koiosVote?.hasRationale) return true;
  if (koiosLookup?.__unresolved) return null;
  return false;
}

function lookupKoiosVoteRationale(lookup, vote) {
  if (!(lookup instanceof Map) || !vote || typeof vote !== "object") return null;
  const txKey = String(vote.tx_hash || "").trim().toLowerCase();
  if (txKey) {
    const byTx = lookup.get(`tx:${txKey}`);
    if (byTx) return byTx;
  }
  const role = normalizeVoteRole(vote.voter_role);
  const voter = String(vote.voter || "").trim().toLowerCase();
  if (role && voter) {
    const byVoter = lookup.get(`${role}:${voter}`);
    if (byVoter) return byVoter;
  }
  return null;
}

async function fetchTextWithTimeout(url, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function pickRationaleText(payload) {
  if (!payload) return "";
  if (typeof payload === "string") return cleanPlainText(payload);
  if (typeof payload !== "object") return "";
  const body = payload.body && typeof payload.body === "object" ? payload.body : payload;
  const structuredFields = [
    body.abstract,
    body.summary,
    body.motivation,
    body.rationaleStatement,
    body.rationale,
    body.precedentDiscussion,
    body.counterargumentDiscussion,
    body.conclusion
  ]
    .filter((value) => typeof value === "string" && value.trim())
    .map((value) => cleanPlainText(value))
    .filter(Boolean);
  if (structuredFields.length > 0) return structuredFields.join("\n\n");
  const directCandidates = [
    body.abstract,
    body.summary,
    body.motivation,
    body.rationaleStatement,
    body.rationale,
    body.precedentDiscussion,
    body.counterargumentDiscussion,
    body.conclusion,
    body.reason,
    body.justification,
    body.explanation,
    body.comment,
    payload.rationale,
    payload.motivation,
    payload.abstract,
    payload.summary
  ];
  for (const candidate of directCandidates) {
    if (typeof candidate === "string" && candidate.trim()) return cleanPlainText(candidate);
  }
  const stack = [payload];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    for (const [k, v] of Object.entries(current)) {
      const key = String(k || "").toLowerCase();
      if (
        typeof v === "string" &&
        v.trim() &&
        (key.includes("rationale") || key.includes("motivation") || key.includes("reason") || key.includes("comment"))
      ) {
        return cleanPlainText(v);
      }
      if (v && typeof v === "object") stack.push(v);
    }
  }
  return "";
}

function extractRationaleSections(payload) {
  if (!payload || typeof payload !== "object") return [];
  const body = payload.body && typeof payload.body === "object" ? payload.body : payload;
  // CIP-100 / CIP-136 standard field priority order — each field gets its own section
  const preferred = [
    ["Abstract", body.abstract],
    ["Summary", body.summary],
    ["Motivation", body.motivation],
    ["Rationale", body.rationaleStatement],
    ["Rationale", body.rationale],
    ["Precedent", body.precedentDiscussion],
    ["Counterarguments", body.counterargumentDiscussion],
    ["Conclusion", body.conclusion]
  ];
  const sections = [];
  const usedTexts = new Set();
  for (const [title, value] of preferred) {
    if (typeof value !== "string") continue;
    const text = cleanPlainText(value);
    if (!text || usedTexts.has(text)) continue;
    usedTexts.add(text);
    sections.push({ title, text });
  }
  return sections;
}

async function resolveVoteRationaleData(rationaleUrl) {
  const url = String(rationaleUrl || "").trim();
  if (!url) return { text: "", sections: [], reachable: false, payload: null, authorImageUrl: "" };
  if (voteRationaleCache.has(url)) {
    const cached = voteRationaleCache.get(url);
    if (cached && typeof cached === "object") {
      return {
        text: String(cached.text || ""),
        sections: Array.isArray(cached.sections) ? cached.sections : [],
        reachable: cached.reachable === true,
        payload: cached.payload && typeof cached.payload === "object" ? cached.payload : null,
        authorImageUrl: String(cached.authorImageUrl || "")
      };
    }
    return { text: String(cached || ""), sections: [], reachable: false, payload: null, authorImageUrl: "" };
  }

  const candidates = normalizeIpfsUrl(url);
  if (candidates.length === 0 && (url.startsWith("http://") || url.startsWith("https://"))) {
    candidates.push(url);
  }
  let resolvedText = "";
  let resolvedSections = [];
  let resolvedPayload = null;
  let resolvedAuthorImageUrl = "";
  let reachable = false;
  for (const candidate of candidates) {
    const raw = await fetchTextWithTimeout(candidate, 8000);
    if (!raw) continue;
    reachable = true;
    try {
      const jsonPayload = JSON.parse(raw);
      resolvedPayload = jsonPayload && typeof jsonPayload === "object" ? jsonPayload : null;
      resolvedSections = extractRationaleSections(jsonPayload);
      resolvedText = pickRationaleText(jsonPayload);
      resolvedAuthorImageUrl = extractAuthorImageUrl(jsonPayload);
      if (!resolvedText && typeof raw === "string") resolvedText = cleanPlainText(raw);
    } catch {
      resolvedText = cleanPlainText(raw);
      resolvedSections = resolvedText ? [{ title: "Rationale", text: resolvedText }] : [];
    }
    if (resolvedText) break;
  }
  const out = {
    text: resolvedText || "",
    sections: resolvedSections,
    reachable,
    payload: resolvedPayload,
    authorImageUrl: resolvedAuthorImageUrl
  };
  voteRationaleCache.set(url, out);
  return out;
}

function extractAuthorImageUrl(payload) {
  if (!payload || typeof payload !== "object") return "";
  for (const author of (Array.isArray(payload.authors) ? payload.authors : [])) {
    if (!author || typeof author !== "object") continue;
    const raw = String(author.imageUrl || author.image || "").trim();
    if (!raw) continue;
    if (raw.startsWith("ipfs://")) return `https://ipfs.blockfrost.dev/ipfs/${raw.slice(7)}`;
    if (raw.startsWith("http://") || raw.startsWith("https://")) return raw;
  }
  return "";
}

function isValidRationaleUrlFormat(url) {
  const v = String(url || "").trim();
  return /^https?:\/\//i.test(v) || /^ipfs:\/\//i.test(v);
}

function extractBodyFieldText(body, key) {
  if (!body || typeof body !== "object") return "";
  return pickStringValue(body[key]);
}

function countDistinctConstitutionCitations(text) {
  const source = String(text || "");
  if (!source.trim()) return 0;
  const refs = new Set();
  const patterns = [
    /\barticle\s+[ivxlcdm0-9]+(?:\s*,?\s*section\s+[0-9]+(?:\.[0-9]+)*)?/gi,
    /\bart\.\s*[ivxlcdm0-9]+(?:\s*,?\s*sec\.\s*[0-9]+(?:\.[0-9]+)*)?/gi,
    /\bsection\s+[0-9]+(?:\.[0-9]+)*/gi,
    /\bsec\.\s*[0-9]+(?:\.[0-9]+)*/gi
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const normalized = String(match?.[0] || "").replace(/\s+/g, " ").trim().toLowerCase();
      if (normalized) refs.add(normalized);
    }
  }
  return refs.size;
}

function countRelevantArticlesReferences(payload) {
  if (!payload || typeof payload !== "object") return 0;
  const body = payload.body && typeof payload.body === "object" ? payload.body : payload;
  const refs = Array.isArray(body.references) ? body.references : (Array.isArray(payload.references) ? payload.references : []);
  let count = 0;
  for (const ref of refs) {
    if (!ref || typeof ref !== "object") continue;
    const typeValue = String(ref["@type"] || ref.type || "").trim().toLowerCase();
    if (typeValue === "relevantarticles") count += 1;
  }
  return count;
}

function collectSignatureStrings(value, output = []) {
  if (!value || typeof value !== "object") return output;
  const stack = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    for (const [k, v] of Object.entries(current)) {
      const key = String(k || "").toLowerCase();
      if (key.includes("signature")) {
        if (typeof v === "string" && v.trim()) output.push(v.trim());
        if (Array.isArray(v)) {
          for (const item of v) {
            if (typeof item === "string" && item.trim()) output.push(item.trim());
            else if (item && typeof item === "object") stack.push(item);
          }
        } else if (v && typeof v === "object") {
          const picked = pickStringValue(v);
          if (picked) output.push(picked);
          stack.push(v);
        }
      } else if (v && typeof v === "object") {
        stack.push(v);
      }
    }
  }
  return output;
}

function normalizeNameForMatch(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function computeCommitteeRationaleQualityFromSignals(signals) {
  const availability = signals.urlValid && signals.urlReachable ? 25 : 0;
  const structureBase =
    (signals.hasSummary ? 7 : 0) +
    (signals.hasRationaleStatement ? 7 : 0) +
    (signals.summaryLengthValid ? 3 : 0) +
    (signals.rationaleStatementLengthValid ? 3 : 0) +
    (signals.hasPrecedentDiscussion ? 2 : 0) +
    (signals.hasCounterargumentDiscussion ? 2 : 0) +
    (signals.hasConclusion ? 2 : 0) +
    Number(signals.bodyLengthBand || 0) +
    (signals.signatureContainsMemberName ? 6 : 0);
  const groundingBase =
    (signals.distinctCitationCount >= 1 ? 6 : 0) +
    (signals.distinctCitationCount >= 2 ? 6 : 0) +
    (signals.relevantArticlesCount >= 1 ? 6 : 0) +
    (signals.relevantArticlesCount >= 2 ? 6 : 0);
  const structure = structureBase * 1.25;
  const grounding = groundingBase * 1.25;
  const total = Math.max(0, Math.min(100, availability + structure + grounding));
  return Math.round(total * 10) / 10;
}

async function buildCommitteeRationaleSignals(vote, memberName) {
  const url = String(vote?.rationaleUrl || "").trim();
  const urlValid = isValidRationaleUrlFormat(url);
  let resolved = { text: "", sections: [], reachable: false, payload: null };
  if (urlValid) {
    resolved = await resolveVoteRationaleData(url);
  }
  const payload = resolved.payload && typeof resolved.payload === "object" ? resolved.payload : null;
  const body = payload && payload.body && typeof payload.body === "object" ? payload.body : payload;
  const summary = extractBodyFieldText(body, "summary");
  const rationaleStatement = extractBodyFieldText(body, "rationaleStatement");
  const precedentDiscussion = extractBodyFieldText(body, "precedentDiscussion");
  const counterargumentDiscussion = extractBodyFieldText(body, "counterargumentDiscussion");
  const conclusion = extractBodyFieldText(body, "conclusion");
  const totalBodyChars =
    summary.length +
    rationaleStatement.length +
    precedentDiscussion.length +
    counterargumentDiscussion.length +
    conclusion.length;
  const bodyLengthBand =
    totalBodyChars >= 5900 ? 4 :
    totalBodyChars >= 4500 ? 3 :
    totalBodyChars >= 3300 ? 2 :
    totalBodyChars >= 2000 ? 1 : 0;
  const citationSource = [
    summary,
    rationaleStatement,
    precedentDiscussion,
    counterargumentDiscussion,
    conclusion,
    resolved.text
  ].filter(Boolean).join("\n");
  const distinctCitationCount = countDistinctConstitutionCitations(citationSource);
  const relevantArticlesCount = countRelevantArticlesReferences(payload);
  const signatureStrings = collectSignatureStrings(payload, []);
  const normalizedMemberName = normalizeNameForMatch(memberName);
  const signatureContainsMemberName =
    normalizedMemberName.length > 0 &&
    signatureStrings.some((sig) => normalizeNameForMatch(sig).includes(normalizedMemberName));

  const signals = {
    urlValid,
    urlReachable: resolved.reachable === true,
    hasSummary: summary.length > 0,
    hasRationaleStatement: rationaleStatement.length > 0,
    summaryLengthValid: summary.length > 0 && summary.length <= 300,
    rationaleStatementLengthValid: rationaleStatement.length >= 400,
    hasPrecedentDiscussion: precedentDiscussion.length > 0,
    hasCounterargumentDiscussion: counterargumentDiscussion.length > 0,
    hasConclusion: conclusion.length > 0,
    totalBodyChars,
    bodyLengthBand,
    distinctCitationCount,
    relevantArticlesCount,
    signatureContainsMemberName
  };
  return {
    rationaleQualityScore: computeCommitteeRationaleQualityFromSignals(signals),
    rationaleScoringSignals: signals
  };
}

async function enrichCommitteeVotesWithQualitySignals(committeeMembers) {
  if (!Array.isArray(committeeMembers) || committeeMembers.length === 0) return;
  const tasks = [];
  for (const member of committeeMembers) {
    for (const vote of Array.isArray(member?.votes) ? member.votes : []) {
      tasks.push({ member, vote });
    }
  }
  if (tasks.length === 0) return;
  const concurrency = Math.max(1, Math.min(6, SYNC_CONCURRENCY));
  await mapLimit(tasks, concurrency, async ({ member, vote }) => {
    if (!vote || typeof vote !== "object") return;
    const result = await buildCommitteeRationaleSignals(vote, member?.name || "");
    vote.rationaleQualityScore = result.rationaleQualityScore;
    vote.rationaleScoringSignals = result.rationaleScoringSignals;
  });
}

function extractProposalNameAndRationale(proposalId, detail, metadataEnvelope) {
  const metadata = metadataEnvelope?.json_metadata;
  const body = metadata && typeof metadata === "object" && metadata.body && typeof metadata.body === "object"
    ? metadata.body
    : metadata && typeof metadata === "object"
      ? metadata
      : null;

  const rawName =
    body?.title ||
    body?.name ||
    body?.displayName ||
    body?.display_name ||
    body?.label ||
    `${titleCase(detail?.governance_type || "Governance action")} (${proposalId.slice(0, 16)}...)`;
  const rawRationale = body?.rationale || body?.motivation || body?.abstract || "";

  return {
    actionName: cleanPlainText(rawName),
    rationaleText: cleanPlainText(rawRationale) || "No rationale metadata available for this governance action."
  };
}

function resolveName(metadata, drepId) {
  if (!metadata || typeof metadata !== "object") return "";
  const body = metadata.body && typeof metadata.body === "object" ? metadata.body : metadata;
  const candidates = [
    body.givenName,
    body.given_name,
    body.name,
    body.displayName,
    body.display_name,
    body.title
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed && trimmed.toLowerCase() !== "[object object]") {
        return trimmed;
      }
    }
  }
  return "";
}

function pickStringValue(value) {
  if (typeof value === "string") {
    const t = value.trim();
    return t && t.toLowerCase() !== "[object object]" ? t : "";
  }
  if (value && typeof value === "object") {
    const v = value["@value"];
    if (typeof v === "string") {
      const t = v.trim();
      return t && t.toLowerCase() !== "[object object]" ? t : "";
    }
  }
  return "";
}

function resolveNameFromRawMetadata(metadata) {
  if (!metadata || typeof metadata !== "object") return "";
  const body = metadata.body && typeof metadata.body === "object" ? metadata.body : metadata;
  const candidates = [
    body.givenName,
    body.given_name,
    body.name,
    body.displayName,
    body.display_name,
    body.title,
    body.dRepName,
    body.drepName
  ];
  for (const c of candidates) {
    const picked = pickStringValue(c);
    if (picked) return picked;
  }
  return "";
}

function computeTransparencyScore(metadataEnvelope) {
  const metadata = metadataEnvelope?.json_metadata;
  if (!metadata || typeof metadata !== "object") return 20;
  const body = metadata.body && typeof metadata.body === "object" ? metadata.body : metadata;
  let score = 25;
  if (body.givenName || body.given_name || body.name || body.displayName || body.display_name || body.title) score += 25;
  if (body.objectives || body.motivation || body.rationale || body.vision) score += 20;
  if (body.qualifications || body.experience || body.references || body.links) score += 20;
  if (body.image || body.image_url || body.bio || body.description) score += 10;
  return Math.min(100, score);
}

function normalizeIpfsUrl(input) {
  const url = String(input || "").trim();
  if (!url) return [];
  if (url.startsWith("ipfs://")) {
    const cidPath = url.replace("ipfs://", "").replace(/^ipfs\//, "");
    return [
      `https://ipfs.blockfrost.dev/ipfs/${cidPath}`,
      `https://ipfs.filebase.io/ipfs/${cidPath}`,
      `https://ipfs.io/ipfs/${cidPath}`,
      `https://gateway.pinata.cloud/ipfs/${cidPath}`
    ];
  }
  if (url.startsWith("http://") || url.startsWith("https://")) return [url];
  return [];
}

function extractNameFromAnchorJson(payload) {
  if (!payload || typeof payload !== "object") return "";
  const authors = Array.isArray(payload.authors) ? payload.authors : [];
  for (const author of authors) {
    if (author && typeof author === "object" && typeof author.name === "string") {
      const name = author.name.trim();
      if (name) return name;
    }
  }
  const body = payload.body && typeof payload.body === "object" ? payload.body : payload;
  const candidates = [body.givenName, body.given_name, body.name, body.displayName, body.display_name, body.title];
  for (const c of candidates) {
    if (typeof c === "string") {
      const t = c.trim();
      if (t && t.toLowerCase() !== "[object object]") return t;
    }
  }
  return "";
}

async function fetchJsonWithTimeout(url, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function collectHexHashes(value, output = new Set()) {
  if (typeof value === "string") {
    const lower = value.toLowerCase();
    const matches = lower.match(/[0-9a-f]{56}/g);
    if (matches) {
      for (const m of matches) output.add(m);
    }
    return output;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectHexHashes(item, output);
    return output;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      collectHexHashes(k, output);
      collectHexHashes(v, output);
    }
  }
  return output;
}

function parseCommitteeMetadataNameMap(metadataEnvelope) {
  const out = new Map();
  if (!metadataEnvelope || typeof metadataEnvelope !== "object") return out;
  const meta = metadataEnvelope.json_metadata;
  if (!meta || typeof meta !== "object") return out;
  const body = meta.body && typeof meta.body === "object" ? meta.body : meta;
  const textChunks = [body.rationale, body.motivation, body.abstract, body.summary]
    .filter((x) => typeof x === "string" && x.trim());
  if (textChunks.length === 0) return out;
  const text = textChunks.join("\n");
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  function addAlias(alias, name) {
    const a = String(alias || "").trim();
    const n = String(name || "").trim();
    if (!a || !n) return;
    out.set(a.toLowerCase(), n);
  }

  function parseCredentials(cell) {
    const c = String(cell || "");
    const results = [];
    const bech = c.match(/\bcc_(?:cold|hot)1[0-9a-z]+\b/gi) || [];
    const prefixedHex = c.match(/\b(?:scripthash|keyhash)-[0-9a-f]{56}\b/gi) || [];
    const bareHex = c.match(/\b[0-9a-f]{56}\b/gi) || [];
    for (const x of bech) results.push(x);
    for (const x of prefixedHex) results.push(x);
    for (const x of bareHex) results.push(x);
    return Array.from(new Set(results));
  }

  for (const line of lines) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").map((x) => x.trim()).filter((_, i, arr) => i > 0 && i < arr.length - 1);
    if (cells.length < 2) continue;
    const isSeparator = cells.every((c) => /^:?-{3,}:?$/.test(c.replace(/\s+/g, "")));
    if (isSeparator) continue;
    const memberName = cells[0];
    if (!memberName || /^member$/i.test(memberName)) continue;
    for (let i = 1; i < cells.length; i += 1) {
      const creds = parseCredentials(cells[i]);
      for (const cred of creds) addAlias(cred, memberName);
    }
  }

  return out;
}

async function resolveCommitteeMemberNameFromKoiosVoteMeta(ccHotId) {
  if (!ccHotId) return "";
  const encoded = encodeURIComponent(ccHotId);
  // Fetch more votes so members who haven't anchored recently are not missed.
  const voteRows = await koiosGet(`/vote_list?voter_role=eq.ConstitutionalCommittee&voter_id=eq.${encoded}&order=block_time.desc&limit=50`)
    .catch(() => []);
  if (!Array.isArray(voteRows) || voteRows.length === 0) return "";
  // Collect all unique anchor URLs from all votes before fetching, so we
  // try every candidate without hammering the same URL twice.
  const seenUrls = new Set();
  const anchorUrls = [];
  for (const vote of voteRows) {
    const anchorUrl = typeof vote?.meta_url === "string" ? vote.meta_url.trim() : "";
    if (!anchorUrl || seenUrls.has(anchorUrl)) continue;
    seenUrls.add(anchorUrl);
    anchorUrls.push(anchorUrl);
  }
  for (const anchorUrl of anchorUrls) {
    const candidates = normalizeIpfsUrl(anchorUrl);
    for (const candidate of candidates) {
      const payload = await fetchJsonWithTimeout(candidate, 5000);
      const name = extractNameFromAnchorJson(payload);
      if (name) return name;
    }
  }
  return "";
}

function extractImageUrl(imageField) {
  if (!imageField) return "";
  if (typeof imageField === "string") return imageField.trim();
  if (typeof imageField === "object") {
    const candidates = [imageField.contentUrl, imageField.url, imageField.src, imageField["@id"]];
    for (const c of candidates) {
      const picked = pickStringValue(c);
      if (picked) return picked;
    }
  }
  return "";
}

function extractReferences(body) {
  const refs = Array.isArray(body?.references) ? body.references : [];
  const out = [];
  const seen = new Set();
  for (const ref of refs) {
    if (!ref || typeof ref !== "object") continue;
    const uri = pickStringValue(ref.uri);
    if (!uri) continue;
    if (seen.has(uri)) continue;
    seen.add(uri);
    const label = pickStringValue(ref.label) || uri;
    out.push({ label, uri });
  }
  return out;
}

function extractDrepProfile(metadata) {
  if (!metadata || typeof metadata !== "object") {
    return {
      name: "",
      bio: "",
      motivations: "",
      objectives: "",
      qualifications: "",
      email: "",
      imageUrl: "",
      references: []
    };
  }
  const body = metadata.body && typeof metadata.body === "object" ? metadata.body : metadata;
  const name =
    pickStringValue(body.givenName) ||
    pickStringValue(body.given_name) ||
    pickStringValue(body.name) ||
    pickStringValue(body.displayName) ||
    pickStringValue(body.display_name) ||
    pickStringValue(body.title) ||
    pickStringValue(body.dRepName) ||
    pickStringValue(body.drepName) ||
    "";
  return {
    name,
    bio: pickStringValue(body.bio),
    motivations: pickStringValue(body.motivations) || pickStringValue(body.motivation),
    objectives: pickStringValue(body.objectives),
    qualifications: pickStringValue(body.qualifications),
    email: pickStringValue(body.email),
    imageUrl: extractImageUrl(body.image),
    references: extractReferences(body)
  };
}

function mergeDrepProfiles(primary, fallback) {
  const p = primary || {};
  const f = fallback || {};
  const refs = [];
  const seen = new Set();
  for (const item of [...(p.references || []), ...(f.references || [])]) {
    if (!item || !item.uri) continue;
    if (seen.has(item.uri)) continue;
    seen.add(item.uri);
    refs.push(item);
  }
  return {
    name: p.name || f.name || "",
    bio: p.bio || f.bio || "",
    motivations: p.motivations || f.motivations || "",
    objectives: p.objectives || f.objectives || "",
    qualifications: p.qualifications || f.qualifications || "",
    email: p.email || f.email || "",
    imageUrl: p.imageUrl || f.imageUrl || "",
    references: refs
  };
}

async function fetchRawBytesWithTimeout(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return null;
    const buf = await response.arrayBuffer();
    return Buffer.from(buf);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function enrichProposalMetadataWithIpfsFallback(metadata) {
  if (!metadata || typeof metadata !== "object") return metadata;
  if (metadata.json_metadata && typeof metadata.json_metadata === "object") return metadata;
  const url = String(metadata.url || "").trim();
  if (!url) return metadata;

  // Resolve HTTP URL(s) to try
  const httpUrls = url.startsWith("ipfs://") ? normalizeIpfsUrl(url) : [url];

  let rawBytes = null;
  let rawPayload = null;
  for (const httpUrl of httpUrls) {
    rawBytes = await fetchRawBytesWithTimeout(httpUrl).catch(() => null);
    if (rawBytes) {
      try { rawPayload = JSON.parse(rawBytes.toString("utf8")); } catch { rawPayload = null; }
      if (rawPayload && typeof rawPayload === "object") break;
      rawBytes = null;
    }
  }

  if (!rawPayload || typeof rawPayload !== "object") return metadata;

  // Verify using BLAKE2b-256 (the algorithm Cardano actually uses for anchor hashes).
  // Blockfrost incorrectly uses SHA-256 for its own HASH_MISMATCH check, causing false
  // positives. We recompute here so the warning is only shown for genuine mismatches.
  let hashMismatch = false;
  const onChainHash = String(metadata.hash || "").trim().toLowerCase();
  if (onChainHash && rawBytes) {
    try {
      const computed = blake2b256(rawBytes).toString("hex");
      hashMismatch = computed !== onChainHash;
    } catch {
      // If hashing fails for any reason, don't show a warning
      hashMismatch = false;
    }
  }

  return { ...metadata, json_metadata: rawPayload, hashMismatch };
}

async function fetchRawMetadataByUrl(metadataUrl, payloadCache) {
  const url = String(metadataUrl || "").trim();
  if (!url) return null;
  if (payloadCache.has(url)) return payloadCache.get(url);
  let payload = null;
  if (url.startsWith("ipfs://")) {
    const candidates = normalizeIpfsUrl(url);
    for (const candidate of candidates) {
      payload = await fetchJsonWithTimeout(candidate, 5000);
      if (payload && typeof payload === "object") break;
    }
  } else {
    payload = await fetchJsonWithTimeout(url, 5000);
  }
  payloadCache.set(url, payload || null);
  return payload || null;
}

async function resolveDrepNameFromMetadataEnvelope(metadataEnvelope, nameCache, payloadCache) {
  if (!metadataEnvelope || typeof metadataEnvelope !== "object") return "";
  const direct = resolveName(metadataEnvelope.json_metadata, metadataEnvelope.drep_id || "");
  if (direct) return direct;

  const metadataUrl = typeof metadataEnvelope.url === "string" ? metadataEnvelope.url.trim() : "";
  if (!metadataUrl) return "";
  if (nameCache.has(metadataUrl)) return nameCache.get(metadataUrl) || "";
  const rawPayload = await fetchRawMetadataByUrl(metadataUrl, payloadCache);
  const resolved = resolveNameFromRawMetadata(rawPayload);
  nameCache.set(metadataUrl, resolved || "");
  return resolved || "";
}

// ── Governance metadata verification ────────────────────────────────────────
// Verifies governance anchors (DRep registration, governance actions, vote
// rationales) against their on-chain hash using the
// @amanita-labs/cardano-governance-metadata library, and ADDS a non-blocking
// `metadataVerification` field to the relevant API responses.
// Enabled by default; set GOV_META_VERIFY_SHADOW=0/false/off to disable.
// Results are cached by anchor (url+hash is immutable), so each anchor is only
// fetched/verified once.
const GOV_META_VERIFY_SHADOW = !["0", "false", "off"].includes(
  String(process.env.GOV_META_VERIFY_SHADOW ?? "1").trim().toLowerCase()
);
let govMetaLibPromise = null;
const govMetaVerifyCache = new Map(); // `${url}|${hash}` -> verification result
function loadGovMetaLib() {
  if (!govMetaLibPromise) {
    govMetaLibPromise = import("./frontend/node_modules/@amanita-labs/cardano-governance-metadata/dist/index.js")
      .catch((e) => { console.warn("[gov-meta] library failed to load:", e?.message); return null; });
  }
  return govMetaLibPromise;
}

// Returns { cip, anchorHashValid, schemaValid, schemaError, ms } or null/{error}.
// anchorHashValid (blake2b-256 of raw bytes vs on-chain hash) is the integrity
// signal and works regardless of strict CIP schema conformance; schemaValid is a
// softer diagnostic (many real DReps use non-standard enum values and fail it).
async function shadowVerifyGovMetadata(url, onchainHash, label) {
  if (!GOV_META_VERIFY_SHADOW) return null;
  const anchorUrl = String(url || "").trim();
  const expectHash = String(onchainHash || "").trim().toLowerCase();
  if (!anchorUrl || !expectHash) return null;
  const cacheKey = `${anchorUrl}|${expectHash}`;
  if (govMetaVerifyCache.has(cacheKey)) return govMetaVerifyCache.get(cacheKey);
  const t0 = Date.now();
  try {
    const lib = await loadGovMetaLib();
    if (!lib) return null;
    const fetched = await lib.fetchMetadata(anchorUrl);
    if (!fetched?.success || !fetched.data) {
      console.log(`[gov-meta-shadow] ${label} FETCH-FAILED ${anchorUrl}`);
      return { fetched: false };
    }
    const bytes = fetched.data;
    const computedHash = blake2b256(Buffer.from(bytes)).toString("hex");
    const anchorHashValid = computedHash === expectHash;

    let cip = null, schemaValid = null, schemaError = null;
    try {
      const json = fetched.json || JSON.parse(Buffer.from(bytes).toString("utf8"));
      cip = lib.detectCipStandard(json);
    } catch { /* detection best-effort */ }
    try {
      const r = await lib.resolve(anchorUrl, { anchorHash: onchainHash });
      schemaValid = Boolean(r?.success);
      if (!r?.success) schemaError = r?.error?.code || "FAILED";
    } catch (e) { schemaValid = false; schemaError = e?.message || "ERROR"; }

    const out = { cip, anchorHashValid, schemaValid, schemaError, ms: Date.now() - t0 };
    console.log(`[gov-meta-shadow] ${label} cip=${cip} anchorHash=${anchorHashValid} schema=${schemaValid}${schemaError ? `(${schemaError})` : ""} ${out.ms}ms`);
    govMetaVerifyCache.set(cacheKey, out);
    return out;
  } catch (e) {
    console.warn(`[gov-meta-shadow] ${label} ERROR: ${e?.message}`);
    return { error: e?.message };
  }
}

async function resolveDrepProfileFromMetadataEnvelope(metadataEnvelope, payloadCache) {
  if (!metadataEnvelope || typeof metadataEnvelope !== "object") return extractDrepProfile(null);
  const decodedProfile = extractDrepProfile(metadataEnvelope.json_metadata);
  const metadataUrl = typeof metadataEnvelope.url === "string" ? metadataEnvelope.url.trim() : "";
  if (!metadataUrl) return decodedProfile;
  const rawPayload = await fetchRawMetadataByUrl(metadataUrl, payloadCache);
  const rawProfile = extractDrepProfile(rawPayload);
  return mergeDrepProfiles(decodedProfile, rawProfile);
}

function outcomeFromProposal(proposalDetail) {
  if (!proposalDetail) return "pending";
  if (proposalDetail.enacted_epoch !== null && proposalDetail.enacted_epoch !== undefined) return "yes";
  // Expired/dropped must override ratified for final outcome display.
  if (proposalDetail.dropped_epoch !== null && proposalDetail.dropped_epoch !== undefined) return "no";
  if (proposalDetail.expired_epoch !== null && proposalDetail.expired_epoch !== undefined) return "no";
  if (proposalDetail.ratified_epoch !== null && proposalDetail.ratified_epoch !== undefined) return "yes";
  return "pending";
}

function toPercentMaybe(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (n <= 1) return n * 100;
  return n;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * Recompute thresholdInfo for every proposal in a snapshot using the
 * current resolveThresholdInfo() logic and the snapshot's own thresholdContext.
 * This ensures threshold data is never stale due to code changes — called at
 * startup and inside publishSnapshot so every save reflects current rules.
 */
function refreshAllThresholdInfo(snapshotObj) {
  const pi = snapshotObj?.proposalInfo;
  const tc = snapshotObj?.thresholdContext;
  if (!pi || typeof pi !== "object" || !tc) return;
  for (const info of Object.values(pi)) {
    if (!info || typeof info !== "object") continue;
    info.thresholdInfo = resolveThresholdInfo(
      info.governanceType,
      info.governanceDescription,
      tc
    );
  }
}

/**
 * Backfill votedAtUnix / votedAt / responseHours for votes that were saved
 * with null timestamps but whose voteTxHash is already present in the
 * voteTxTimeCache.  This repairs votes that were persisted in a snapshot
 * before the tx-time cache was populated, and runs cheaply on every delta
 * sync so historical data converges without requiring a full rebuild.
 *
 * @param {Array|Iterable} actors  - array/iterable of actor objects (each has a .votes array)
 * @param {Object} proposalInfoObj - keyed by proposalId, each entry has .submittedAtUnix
 */
function backfillVoteTimestampsFromCache(actors, proposalInfoObj) {
  const pi = proposalInfoObj && typeof proposalInfoObj === "object" ? proposalInfoObj : {};
  let patched = 0;
  for (const actor of (actors || [])) {
    for (const vote of (actor.votes || [])) {
      // Skip if already populated.
      if (vote.votedAtUnix && Number(vote.votedAtUnix) > 0) continue;
      if (!vote.voteTxHash) continue;
      const cached = voteTxTimeCache[vote.voteTxHash];
      if (!cached || Number(cached) <= 0) continue;
      const votedAt = Number(cached);
      vote.votedAtUnix = votedAt;
      vote.votedAt = new Date(votedAt * 1000).toISOString();
      const submittedAt = Number(pi[vote.proposalId]?.submittedAtUnix || 0);
      if (submittedAt > 0 && votedAt >= submittedAt) {
        vote.responseHours = (votedAt - submittedAt) / 3600;
      }
      patched++;
    }
  }
  return patched;
}

function buildThresholdContext(epochParams) {
  if (!epochParams || typeof epochParams !== "object") return {};
  return {
    drep: {
      motionNoConfidence: toPercentMaybe(epochParams.dvt_motion_no_confidence),
      committeeNormal: toPercentMaybe(epochParams.dvt_committee_normal),
      committeeNoConfidence: toPercentMaybe(epochParams.dvt_committee_no_confidence),
      updateToConstitution: toPercentMaybe(epochParams.dvt_update_to_constitution),
      hardForkInitiation: toPercentMaybe(epochParams.dvt_hard_fork_initiation),
      networkGroup: toPercentMaybe(epochParams.dvt_p_p_network_group),
      economicGroup: toPercentMaybe(epochParams.dvt_p_p_economic_group),
      technicalGroup: toPercentMaybe(epochParams.dvt_p_p_technical_group),
      govGroup: toPercentMaybe(epochParams.dvt_p_p_gov_group),
      treasuryWithdrawal: toPercentMaybe(epochParams.dvt_treasury_withdrawal)
    },
    pool: {
      motionNoConfidence: toPercentMaybe(epochParams.pvt_motion_no_confidence),
      committeeNormal: toPercentMaybe(epochParams.pvt_committee_normal),
      committeeNoConfidence: toPercentMaybe(epochParams.pvt_committee_no_confidence),
      hardForkInitiation: toPercentMaybe(epochParams.pvt_hard_fork_initiation),
      securityGroup: toPercentMaybe(epochParams.pvt_p_p_security_group || epochParams.pvtpp_security_group)
    },
    committeeMinSize: Number(epochParams.committee_min_size || 0) || null
  };
}

function inferParameterGroup(governanceDescription) {
  const updateObject = governanceDescription?.contents?.[1];
  if (!updateObject || typeof updateObject !== "object") return null;
  // Use the first changed parameter key to determine the primary DRep group.
  const key = Object.keys(updateObject)[0] || "";
  if (!key) return null;
  const k = key.toLowerCase();
  // Network group: block/tx size limits, execution unit limits, value size, collateral.
  // Must check maxblock/maxtx BEFORE the broad "ex" Technical check below so that
  // maxBlockExecutionUnits and maxTxExecutionUnits land in Network, not Technical.
  if (
    k.startsWith("maxblock") ||
    k.startsWith("maxtx") ||
    k.includes("maxvaluesize") ||
    k.includes("maxcollateral") ||
    k.includes("refscript")
  ) {
    return "Network";
  }
  // Economic group: fees, deposits, UTxO cost, treasury, monetary policy.
  if (
    k.includes("minfee") ||
    k.includes("keydeposit") ||
    k.includes("pooldeposit") ||
    k.includes("coinsperutxo") ||
    k.includes("treasury") ||
    k.includes("monetaryexpansion") ||
    k.includes("poolpledge") ||
    k.includes("poolretire") ||
    k.includes("poolmargin")
  ) {
    return "Economic";
  }
  // Technical group: cost models, script execution prices.
  if (
    k.includes("costmodel") ||
    k.includes("pricemem") ||
    k.includes("pricestep") ||
    k.includes("ex")
  ) {
    return "Technical";
  }
  // Governance group: committee size/terms, DRep thresholds, governance action params.
  if (
    k.includes("committee") ||
    k.includes("govaction") ||
    k.includes("drep")
  ) {
    return "Governance";
  }
  return null;
}

/**
 * Returns true if ANY parameter being changed in this proposal belongs to
 * the Conway "security group" — i.e. requires SPO approval in addition to
 * DRep approval.  Security-group parameters are those whose misconfiguration
 * could directly threaten network liveness.
 * Ref: CIP-1694 / Conway ledger spec pvt_p_p_security_group.
 */
function requiresSecurityGroupVote(governanceDescription) {
  try {
    const updateObject = governanceDescription?.contents?.[1];
    if (!updateObject || typeof updateObject !== "object") return false;
    return Object.keys(updateObject).some((key) => {
      const k = key.toLowerCase();
      return (
        k.startsWith("maxblockbody") ||       // maxBlockBodySize
        k.startsWith("maxblockheader") ||      // maxBlockHeaderSize
        k.startsWith("maxtxsize") ||           // maxTxSize
        k.startsWith("maxvaluesize") ||        // maxValueSize
        k.startsWith("maxblockexecution") ||   // maxBlockExecutionUnits
        k.startsWith("maxtxexecution") ||      // maxTxExecutionUnits
        k.startsWith("maxcollateral") ||       // maxCollateralInputs
        k.startsWith("minfee") ||              // minFeeA, minFeeB, minFeeRefScriptCostPerByte
        k.startsWith("coinsperutxo") ||        // coinsPerUTxOByte
        k.startsWith("txfeeperbyte") ||        // alternative field name for minFeeA
        k.startsWith("txfeefixed")             // alternative field name for minFeeB
      );
    });
  } catch (e) {
    return false;
  }
}

function resolveThresholdInfo(governanceType, governanceDescription, thresholdContext) {
  // Normalise: handle both Blockfrost snake_case ("treasury_withdrawals") and
  // the human-readable titleCase stored in the snapshot ("Treasury withdrawals").
  const type = String(governanceType || "").toLowerCase().replace(/\s+/g, "_");
  // CC threshold: 2/3 of committee members must vote Constitutional
  // Currently 7 members, so 5/7 ≈ 66.67% required
  const CC_THRESHOLD = 66.67;
  const info = {
    drepRequiredPct: null,
    poolRequiredPct: null,
    ccRequiredPct: null,
    parameterGroup: null,
    thresholdLabel: ""
  };

  if (type === "hard_fork_initiation") {
    info.drepRequiredPct = thresholdContext?.drep?.hardForkInitiation ?? null;
    info.poolRequiredPct = thresholdContext?.pool?.hardForkInitiation ?? null;
    info.ccRequiredPct = CC_THRESHOLD;
    info.thresholdLabel = "Hard-fork thresholds";
    return info;
  }
  if (type === "new_committee") {
    // CC does not vote on proposals that change the committee itself
    info.drepRequiredPct = thresholdContext?.drep?.committeeNormal ?? null;
    info.poolRequiredPct = thresholdContext?.pool?.committeeNormal ?? null;
    info.ccRequiredPct = null;
    info.thresholdLabel = "Committee election thresholds";
    return info;
  }
  if (type === "new_constitution") {
    // SPO vote is NOT required for constitution changes
    info.drepRequiredPct = thresholdContext?.drep?.updateToConstitution ?? null;
    info.poolRequiredPct = null;
    info.ccRequiredPct = CC_THRESHOLD;
    info.thresholdLabel = "Constitution update thresholds";
    return info;
  }
  if (type === "treasury_withdrawals") {
    // SPO vote is NOT required for treasury withdrawals
    info.drepRequiredPct = thresholdContext?.drep?.treasuryWithdrawal ?? null;
    info.poolRequiredPct = null;
    info.ccRequiredPct = CC_THRESHOLD;
    info.thresholdLabel = "Treasury withdrawal thresholds";
    return info;
  }
  if (type === "no_confidence") {
    // CC does not vote on no-confidence motions against themselves
    info.drepRequiredPct = thresholdContext?.drep?.motionNoConfidence ?? null;
    info.poolRequiredPct = thresholdContext?.pool?.motionNoConfidence ?? null;
    info.ccRequiredPct = null;
    info.thresholdLabel = "No-confidence thresholds";
    return info;
  }
  if (type === "parameter_change") {
    const group = inferParameterGroup(governanceDescription);
    info.parameterGroup = group;
    info.ccRequiredPct = CC_THRESHOLD;
    if (group === "Network") info.drepRequiredPct = thresholdContext?.drep?.networkGroup ?? null;
    if (group === "Economic") info.drepRequiredPct = thresholdContext?.drep?.economicGroup ?? null;
    if (group === "Technical") info.drepRequiredPct = thresholdContext?.drep?.technicalGroup ?? null;
    if (group === "Governance") info.drepRequiredPct = thresholdContext?.drep?.govGroup ?? null;
    // SPO votes are required only for Conway security-group parameters
    // (network liveness params like max sizes, execution limits, fee coefficients).
    // Governance-group changes (e.g. committeeMinSize) do NOT require SPO votes.
    if (requiresSecurityGroupVote(governanceDescription)) {
      info.poolRequiredPct = thresholdContext?.pool?.securityGroup ?? null;
    }
    info.thresholdLabel = group ? `Parameter change (${group}) thresholds` : "Parameter change thresholds";
    return info;
  }

  if (type === "info_action") {
    info.thresholdLabel = "Informational action";
    return info;
  }

  info.thresholdLabel = "Governance thresholds";
  return info;
}

function tallyVotesByRole(votes) {
  const base = () => ({
    yes: 0,
    no: 0,
    abstain: 0,
    noConfidence: 0,
    other: 0,
    total: 0
  });
  const byRole = {
    drep: base(),
    constitutional_committee: base(),
    stake_pool: base(),
    other: base()
  };

  for (const vote of votes) {
    const normalizedRole = normalizeVoteRole(vote.voter_role);
    const role = byRole[normalizedRole] ? normalizedRole : "other";
    const bucket = byRole[role];
    const v = String(vote.vote || "").toLowerCase();
    if (v === "yes") bucket.yes += 1;
    else if (v === "no") bucket.no += 1;
    else if (v === "abstain") bucket.abstain += 1;
    else if (v.includes("no_confidence")) bucket.noConfidence += 1;
    else bucket.other += 1;
    bucket.total += 1;
  }

  return byRole;
}

function addVoteToRoleBucket(bucket, voteValue) {
  const v = String(voteValue || "").toLowerCase();
  if (v === "yes") bucket.yes += 1;
  else if (v === "no") bucket.no += 1;
  else if (v === "abstain") bucket.abstain += 1;
  else if (v.includes("no_confidence")) bucket.noConfidence += 1;
  else bucket.other += 1;
  bucket.total += 1;
}

function buildProposalVoteStatsFromActorMaps(proposalId, drepById, ccById, spoById) {
  const base = () => ({
    yes: 0,
    no: 0,
    abstain: 0,
    noConfidence: 0,
    other: 0,
    total: 0
  });

  const byRole = {
    drep: base(),
    constitutional_committee: base(),
    stake_pool: base(),
    other: base()
  };

  for (const drep of drepById.values()) {
    const vote = (drep?.votes || []).find((v) => String(v?.proposalId || "") === proposalId);
    if (vote) addVoteToRoleBucket(byRole.drep, vote.vote);
  }
  for (const member of ccById.values()) {
    const vote = (member?.votes || []).find((v) => String(v?.proposalId || "") === proposalId);
    if (vote) addVoteToRoleBucket(byRole.constitutional_committee, vote.vote);
  }
  for (const pool of spoById.values()) {
    const vote = (pool?.votes || []).find((v) => String(v?.proposalId || "") === proposalId);
    if (vote) addVoteToRoleBucket(byRole.stake_pool, vote.vote);
  }

  return byRole;
}

// forceActive: caller guarantees nextVote is the most-recent cast vote for this proposal
// (e.g. first entry in a desc-order Blockfrost response). Bypasses timestamp comparison.
function upsertActorVoteByProposal(votes, nextVote, forceActive = false) {
  if (!Array.isArray(votes) || !nextVote || !nextVote.proposalId) return;
  const idx = votes.findIndex((v) => String(v?.proposalId || "") === String(nextVote.proposalId));
  if (idx < 0) {
    votes.push(nextVote);
    return;
  }
  const existing = votes[idx];
  const existingTs = Number(existing.votedAtUnix || 0);
  const nextTs = Number(nextVote.votedAtUnix || 0);
  // forceActive: caller proved this is newest (desc-order position)
  // nextIsNewer: strictly proven by timestamp
  // nextWinsOnTie: both timestamps unknown AND existing never live-updated
  const nextIsNewer = nextTs > existingTs;
  const nextWinsOnTie = existingTs === 0 && nextTs === 0 && !existing.voteHistory;
  // forceActive must not demote a provably newer existing vote
  const existingProvablyNewer = existingTs > 0 && nextTs > 0 && existingTs > nextTs;
  if ((forceActive && !existingProvablyNewer) || nextIsNewer || nextWinsOnTie) {
    nextVote.voteHistory = [...(existing.voteHistory || []), { ...existing, voteHistory: undefined }];
    votes[idx] = nextVote;
  } else {
    if (!existing.voteHistory) existing.voteHistory = [];
    existing.voteHistory.push({ ...nextVote, voteHistory: undefined });
  }
}

function toInt(value) {
  if (value === null || value === undefined || value === "") return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function toBigInt(value) {
  if (value === null || value === undefined || value === "") return 0n;
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return 0n;
    return BigInt(Math.trunc(value));
  }
  const asString = String(value).trim();
  if (!asString) return 0n;
  try {
    return BigInt(asString);
  } catch {
    return 0n;
  }
}

function pct2BigInt(numerator, denominator) {
  if (denominator <= 0n) return null;
  return Number((numerator * 10000n) / denominator) / 100;
}

function toFixedPct(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return round2(n);
}

function fromLovelace(value) {
  return Math.round((Number(toBigInt(value)) / 1_000_000) * 100) / 100;
}

const SPO_FORMULA_TRANSITION_GOV_ACTION =
  "gov_action1pvv5wmjqhwa4u85vu9f4ydmzu2mgt8n7et967ph2urhx53r70xusqnmm525";
const SPO_FORMULA_TRANSITION_EPOCH = 534;

function buildNomosModelFromKoiosSummary(summary) {
  if (!summary || typeof summary !== "object") return null;

  const proposalType = String(summary.proposal_type || "");
  const isNoConfidence = proposalType === "NoConfidence";
  const proposalId = String(summary.proposal_id || "").trim();
  const epochNo = toInt(summary.epoch_no);
  const useNewSpoFormula =
    proposalId === SPO_FORMULA_TRANSITION_GOV_ACTION ||
    (Number.isFinite(epochNo) && epochNo >= SPO_FORMULA_TRANSITION_EPOCH);
  const isHardForkInitiation = proposalType === "HardForkInitiation";

  const drepActiveYes = toBigInt(summary.drep_active_yes_vote_power);
  const drepActiveNo = toBigInt(summary.drep_active_no_vote_power);
  const drepActiveAbstain = toBigInt(summary.drep_active_abstain_vote_power);
  const drepAlwaysAbstain = toBigInt(summary.drep_always_abstain_vote_power);
  const drepAlwaysNoConfidence = toBigInt(summary.drep_always_no_confidence_vote_power);
  const drepTotalRaw = toBigInt(summary.drep_total_vote_power);
  const drepInactive = toBigInt(summary.drep_inactive_vote_power);
  const drepDerivedTotal =
    drepTotalRaw > 0n
      ? drepTotalRaw
      : drepActiveYes + drepActiveNo + drepActiveAbstain + drepAlwaysAbstain + drepAlwaysNoConfidence + drepInactive;

  const drepNotVotedRaw =
    drepDerivedTotal -
    drepActiveYes -
    drepActiveNo -
    drepActiveAbstain -
    drepAlwaysAbstain -
    drepAlwaysNoConfidence -
    drepInactive;
  const drepNotVoted = drepNotVotedRaw > 0n ? drepNotVotedRaw : 0n;
  const drepYesTotal = isNoConfidence ? drepActiveYes + drepAlwaysNoConfidence : drepActiveYes;
  const drepNoTotal = drepActiveNo;
  const drepNoConfidenceTotal = isNoConfidence ? 0n : drepAlwaysNoConfidence;
  const drepAbstainTotal = drepActiveAbstain + drepAlwaysAbstain;
  const drepOutcomeDenominator = drepYesTotal + drepNoTotal + drepNoConfidenceTotal + drepNotVoted;
  const drepDistributionDenominator = drepDerivedTotal - drepInactive;
  const drepYesPct = pct2BigInt(drepYesTotal, drepOutcomeDenominator);
  const drepNoPct = pct2BigInt(drepNoTotal + drepNoConfidenceTotal + drepNotVoted, drepOutcomeDenominator);
  const drepAbstainPct = pct2BigInt(drepAbstainTotal, drepDistributionDenominator);
  const drepNotVotedPct = pct2BigInt(drepNotVoted, drepDistributionDenominator);

  const spoActiveYes = toBigInt(summary.pool_active_yes_vote_power);
  const spoActiveNo = toBigInt(summary.pool_active_no_vote_power);
  const spoActiveAbstain = toBigInt(summary.pool_active_abstain_vote_power);
  const spoAlwaysAbstain = toBigInt(summary.pool_passive_always_abstain_vote_power);
  const spoAlwaysNoConfidence = toBigInt(summary.pool_passive_always_no_confidence_vote_power);
  const spoNoVotePower = toBigInt(summary.pool_no_vote_power);
  const spoStoredTotal = toBigInt(summary.pool_total_vote_power);
  const hasKoiosNoVotePower = summary.pool_no_vote_power !== null && summary.pool_no_vote_power !== undefined;
  const spoBreakdownSum =
    spoActiveYes + spoActiveNo + spoActiveAbstain + spoAlwaysAbstain + spoAlwaysNoConfidence;
  const spoEffectiveTotal = hasKoiosNoVotePower
    ? spoActiveYes + spoNoVotePower + spoActiveAbstain + spoAlwaysAbstain
    : (spoStoredTotal > spoBreakdownSum ? spoStoredTotal : spoBreakdownSum);
  const spoNotVotedFromKoiosRaw = hasKoiosNoVotePower
    ? spoNoVotePower - spoActiveNo - spoAlwaysNoConfidence
    : spoEffectiveTotal - spoActiveYes - spoActiveNo - spoActiveAbstain - spoAlwaysAbstain - spoAlwaysNoConfidence;
  const spoNotVoted = spoNotVotedFromKoiosRaw > 0n ? spoNotVotedFromKoiosRaw : 0n;

  let spoYesTotal = 0n;
  let spoNoTotal = 0n;
  let spoAbstainTotal = 0n;
  let spoOutcomeDenominator = 0n;

  if (useNewSpoFormula) {
    let spoNotVotedCalc = spoNotVoted;
    if (isHardForkInitiation) {
      spoYesTotal = spoActiveYes;
      spoAbstainTotal = spoActiveAbstain;
      spoNotVotedCalc = spoNotVoted + spoAlwaysNoConfidence + spoAlwaysAbstain;
    } else if (isNoConfidence) {
      spoYesTotal = spoActiveYes + spoAlwaysNoConfidence;
      spoAbstainTotal = spoActiveAbstain + spoAlwaysAbstain;
    } else {
      spoYesTotal = spoActiveYes;
      spoAbstainTotal = spoActiveAbstain + spoAlwaysAbstain;
    }
    spoNoTotal = spoActiveNo + spoNotVotedCalc;
    spoOutcomeDenominator = spoEffectiveTotal - spoAbstainTotal;
  } else {
    spoYesTotal = spoActiveYes;
    spoNoTotal = spoActiveNo + spoAlwaysNoConfidence;
    spoAbstainTotal = spoActiveAbstain + spoAlwaysAbstain;
    spoOutcomeDenominator = spoActiveYes + spoActiveNo + spoAlwaysNoConfidence;
  }

  const spoYesPct = pct2BigInt(spoYesTotal, spoOutcomeDenominator);
  const spoNoPct = pct2BigInt(spoNoTotal, spoOutcomeDenominator);
  const spoAbstainPct = pct2BigInt(spoAbstainTotal, spoEffectiveTotal);
  const spoNotVotedPct = pct2BigInt(spoNotVoted, spoEffectiveTotal);

  const ccYes = toInt(summary.committee_yes_votes_cast);
  const ccNo = toInt(summary.committee_no_votes_cast);
  const ccAbstain = toInt(summary.committee_abstain_votes_cast);

  return {
    source: "koios_proposal_voting_summary",
    proposalType,
    formula: {
      drep: isNoConfidence ? "no-confidence" : "standard",
      spo: useNewSpoFormula ? `new-${isHardForkInitiation ? "hardfork" : isNoConfidence ? "no-confidence" : "standard"}` : "legacy"
    },
    drep: {
      model: isNoConfidence ? "nomos-no-confidence" : "nomos-standard",
      yesPct: drepYesPct,
      noPct: drepNoPct,
      abstainPct: drepAbstainPct,
      notVotedPct: drepNotVotedPct,
      yesLovelace: drepYesTotal.toString(),
      noLovelace: drepNoTotal.toString(),
      abstainLovelace: drepAbstainTotal.toString(),
      notVotedLovelace: drepNotVoted.toString(),
      noConfidenceLovelace: drepNoConfidenceTotal.toString(),
      activeYesLovelace: drepActiveYes.toString(),
      activeNoLovelace: drepActiveNo.toString(),
      activeAbstainLovelace: drepActiveAbstain.toString(),
      alwaysAbstainLovelace: drepAlwaysAbstain.toString(),
      alwaysNoConfidenceLovelace: drepAlwaysNoConfidence.toString(),
      inactiveLovelace: drepInactive.toString(),
      derivedTotalLovelace: drepDerivedTotal.toString()
    },
    spo: {
      yesPct: spoYesPct,
      noPct: spoNoPct,
      abstainPct: spoAbstainPct,
      notVotedPct: spoNotVotedPct,
      yesLovelace: spoYesTotal.toString(),
      noLovelace: spoNoTotal.toString(),
      abstainLovelace: spoAbstainTotal.toString(),
      notVotedLovelace: spoNotVoted.toString(),
      activeYesLovelace: spoActiveYes.toString(),
      activeNoLovelace: spoActiveNo.toString(),
      activeAbstainLovelace: spoActiveAbstain.toString(),
      alwaysAbstainLovelace: spoAlwaysAbstain.toString(),
      alwaysNoConfidenceLovelace: spoAlwaysNoConfidence.toString(),
      poolNoVotePowerLovelace: spoNoVotePower.toString(),
      effectiveTotalLovelace: spoEffectiveTotal.toString()
    },
    cc: {
      yesCount: ccYes,
      noCount: ccNo,
      abstainCount: ccAbstain,
      yesPct: toFixedPct(summary.committee_yes_pct),
      noPct: toFixedPct(summary.committee_no_pct)
    },
    friendly: {
      drepYesAda: fromLovelace(drepYesTotal),
      drepNoAda: fromLovelace(drepNoTotal),
      drepAbstainAda: fromLovelace(drepAbstainTotal),
      drepNotVotedAda: fromLovelace(drepNotVoted),
      spoYesAda: fromLovelace(spoYesTotal),
      spoNoAda: fromLovelace(spoNoTotal),
      spoAbstainAda: fromLovelace(spoAbstainTotal),
      spoNotVotedAda: fromLovelace(spoNotVoted)
    }
  };
}

async function blockfrostPost(endpointWithQuery, bodyBuffer, contentType = "application/cbor") {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BLOCKFROST_REQUEST_TIMEOUT_MS);
  let response;
  const started = Date.now();
  try {
    response = await fetch(`${BLOCKFROST_BASE_URL}${endpointWithQuery}`, {
      method: "POST",
      headers: { project_id: BLOCKFROST_API_KEY, "Content-Type": contentType },
      body: bodyBuffer,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
  recordOpsProviderRequest("blockfrost", endpointWithQuery, response.ok, response.status, Date.now() - started);
  const text = await response.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
  return { status: response.status, ok: response.ok, body: parsed };
}

// `opts.baseUrl` / `opts.key` override the app-wide (mainnet) endpoint — used by
// the surveys read path so it can target preview without disturbing the rest of
// the app. Defaults preserve every existing caller's behaviour.
async function blockfrostGet(endpointWithQuery, opts = {}) {
  const baseUrl = opts.baseUrl || BLOCKFROST_BASE_URL;
  const projectId = opts.key || BLOCKFROST_API_KEY;
  for (let attempt = 0; attempt <= BLOCKFROST_MAX_RETRIES; attempt += 1) {
    const elapsed = Date.now() - lastRequestAt;
    if (elapsed < BLOCKFROST_REQUEST_DELAY_MS) {
      await sleep(BLOCKFROST_REQUEST_DELAY_MS - elapsed);
    }
    lastRequestAt = Date.now();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), BLOCKFROST_REQUEST_TIMEOUT_MS);
    let response;
    const started = Date.now();
    try {
      response = await fetch(`${baseUrl}${endpointWithQuery}`, {
        headers: { project_id: projectId },
        signal: controller.signal
      });
      recordOpsProviderRequest("blockfrost", endpointWithQuery, response.ok, response.status, Date.now() - started);
    } finally {
      clearTimeout(timer);
    }

    if (response.ok) return response.json();

    const body = await response.text();
    const status = response.status;
    const isRetryable = status === 429 || status >= 500;
    if (isRetryable && attempt < BLOCKFROST_MAX_RETRIES) {
      const waitMs = Math.min(5000, 800 * (attempt + 1));
      await sleep(waitMs);
      continue;
    }
    throw new Error(`Blockfrost ${status} on ${endpointWithQuery}: ${body}`);
  }
  throw new Error(`Blockfrost retry overflow on ${endpointWithQuery}`);
}

async function koiosGet(endpointWithQuery) {
  for (let attempt = 0; attempt <= KOIOS_MAX_RETRIES; attempt += 1) {
    const elapsed = Date.now() - lastKoiosRequestAt;
    if (elapsed < KOIOS_REQUEST_DELAY_MS) {
      await sleep(KOIOS_REQUEST_DELAY_MS - elapsed);
    }
    lastKoiosRequestAt = Date.now();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), KOIOS_REQUEST_TIMEOUT_MS);
    let response;
    const started = Date.now();
    try {
      const headers = {
        "Content-Type": "application/json"
      };
      if (KOIOS_API_KEY) headers.Authorization = `Bearer ${KOIOS_API_KEY}`;
      response = await fetch(`${KOIOS_BASE_URL}${endpointWithQuery}`, {
        headers,
        signal: controller.signal
      });
      recordOpsProviderRequest("koios", endpointWithQuery, response.ok, response.status, Date.now() - started);
    } finally {
      clearTimeout(timer);
    }

    if (response.ok) return response.json();

    const body = await response.text();
    const status = response.status;
    const isRetryable = status === 429 || status >= 500;
    if (isRetryable && attempt < KOIOS_MAX_RETRIES) {
      const waitMs = Math.min(10000, 1200 * (attempt + 1));
      await sleep(waitMs);
      continue;
    }
    throw new Error(`Koios ${status} on ${endpointWithQuery}: ${body}`);
  }
  throw new Error(`Koios retry overflow on ${endpointWithQuery}`);
}

async function koiosPost(endpointWithQuery, body = {}) {
  for (let attempt = 0; attempt <= KOIOS_MAX_RETRIES; attempt += 1) {
    const elapsed = Date.now() - lastKoiosRequestAt;
    if (elapsed < KOIOS_REQUEST_DELAY_MS) {
      await sleep(KOIOS_REQUEST_DELAY_MS - elapsed);
    }
    lastKoiosRequestAt = Date.now();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), KOIOS_REQUEST_TIMEOUT_MS);
    let response;
    const started = Date.now();
    try {
      const headers = {
        "Content-Type": "application/json"
      };
      if (KOIOS_API_KEY) headers.Authorization = `Bearer ${KOIOS_API_KEY}`;
      response = await fetch(`${KOIOS_BASE_URL}${endpointWithQuery}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body || {}),
        signal: controller.signal
      });
      recordOpsProviderRequest("koios", endpointWithQuery, response.ok, response.status, Date.now() - started);
    } finally {
      clearTimeout(timer);
    }

    if (response.ok) return response.json();

    const bodyText = await response.text();
    const status = response.status;
    const isRetryable = status === 429 || status >= 500;
    if (isRetryable && attempt < KOIOS_MAX_RETRIES) {
      const waitMs = Math.min(10000, 1200 * (attempt + 1));
      await sleep(waitMs);
      continue;
    }
    throw new Error(`Koios ${status} on POST ${endpointWithQuery}: ${bodyText}`);
  }
  throw new Error(`Koios retry overflow on POST ${endpointWithQuery}`);
}

async function fetchRegisteredSpoFallback(limit = 300) {
  const rows = [];
  const pageSize = 100;
  let offset = 0;
  while (rows.length < limit) {
    const batch = await koiosPost(`/pool_list?offset=${offset}&limit=${pageSize}`, {}).catch(() => []);
    if (!Array.isArray(batch) || batch.length === 0) break;
    rows.push(...batch);
    if (batch.length < pageSize) break;
    offset += batch.length;
  }
  return rows.slice(0, limit);
}

async function fetchBlockfrostPoolFallbackRows(limit = 400) {
  const boundedLimit = Number(limit) > 0 ? Number(limit) : 0;
  if (!BLOCKFROST_API_KEY) return [];
  const rows = [];
  let page = 1;
  const pageSize = 100;
  while (boundedLimit <= 0 || rows.length < boundedLimit) {
    let poolRows = [];
    let loaded = false;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        poolRows = await blockfrostGet(`/pools/extended?page=${page}&count=${pageSize}&order=desc`);
        loaded = true;
        break;
      } catch {
        await sleep(Math.min(15000, 800 * (attempt + 1)));
      }
    }
    if (!loaded) break;
    if (!Array.isArray(poolRows) || poolRows.length === 0) break;
    const koiosInfoById = await fetchKoiosPoolInfoByIds(
      poolRows.map((pool) => String(pool?.pool_id || "").trim()).filter(Boolean)
    ).catch(() => new Map());
    for (const pool of poolRows) {
      const id = String(pool?.pool_id || "").trim();
      if (!id) continue;
      const koiosPool = koiosInfoById.get(id) || null;
      const metadata = pool?.metadata && typeof pool.metadata === "object" ? pool.metadata : {};
      const koiosMeta = parseMaybeJsonObject(koiosPool?.meta_json);
      const cached = spoProfileCache.byPool[id] || {};
      const koiosDelegatedDrep = String(koiosPool?.reward_addr_delegated_drep || "").trim();
      const drepRaw = String(koiosDelegatedDrep || cached?.delegatedDrepLiteralRaw || cached?.drepId || "").trim();
      const drepNorm = normalizeLiteral(drepRaw);
      const liveStakeAda = Number(pool?.live_stake || 0) / 1_000_000;
      const activeStakeAda = Number(pool?.active_stake || 0) / 1_000_000;
      const power = Number.isFinite(liveStakeAda) && liveStakeAda > 0 ? liveStakeAda : activeStakeAda;
      const rewardAccount = String(koiosPool?.reward_addr || cached?.rewardAccount || "").trim();
      const hasDelegationIdentity = Boolean(rewardAccount || drepRaw);
      const delegationStatus = drepRaw
        ? classifySpoDelegationStatus(drepNorm)
        : (hasDelegationIdentity ? "Not delegated" : "Unknown");
      const rowName = String(metadata?.ticker || metadata?.name || koiosMeta?.ticker || koiosMeta?.name || "").trim();
      const rowHomepage = String(metadata?.homepage || metadata?.url || koiosMeta?.homepage || koiosPool?.meta_url || "").trim();
      const nextProfile = {
        ...cached,
        rewardAccount,
        drepId: drepRaw,
        delegatedDrepLiteralRaw: drepRaw,
        delegatedDrepLiteral: drepNorm,
        delegationStatus,
        fetchedAt: Date.now()
      };
      const profileChanged =
        String(cached?.rewardAccount || "") !== String(nextProfile.rewardAccount || "") ||
        String(cached?.drepId || "") !== String(nextProfile.drepId || "") ||
        String(cached?.delegatedDrepLiteralRaw || "") !== String(nextProfile.delegatedDrepLiteralRaw || "") ||
        String(cached?.delegatedDrepLiteral || "") !== String(nextProfile.delegatedDrepLiteral || "") ||
        String(cached?.delegationStatus || "") !== String(nextProfile.delegationStatus || "");
      if (profileChanged) {
        spoProfileCache.byPool[id] = nextProfile;
        spoProfileDirty = true;
      }
      rows.push({
        id,
        name: rowName,
        homepage: rowHomepage,
        status: "registered",
        delegatedDrepLiteralRaw: drepRaw,
        delegatedDrepLiteral: drepNorm,
        delegationStatus,
        transparencyScore: null,
        consistency: 0,
        totalEligibleVotes: 0,
        firstVoteBlockTime: Number.MAX_SAFE_INTEGER,
        votingPowerAda: Number.isFinite(power) ? Math.max(0, power) : 0,
        votes: []
      });
      if (boundedLimit > 0 && rows.length >= boundedLimit) break;
    }
    if (poolRows.length < pageSize) break;
    page += 1;
  }
  if (spoProfileDirty) saveSpoProfileCache();
  queueSpoProfileRefresh(rows.map((row) => row.id));
  return rows;
}

async function fetchSpoGovernanceFallbackRows(limit = 400) {
  const boundedLimit = Number(limit) > 0 ? Number(limit) : 0;
  const now = Date.now();
  if (spoFallbackCache.rows.length > 0 && now - spoFallbackCache.fetchedAt < 15 * 60 * 1000) {
    const cachedRows = boundedLimit > 0 ? spoFallbackCache.rows.slice(0, boundedLimit) : spoFallbackCache.rows;
    const hasMetadata = cachedRows.some(
      (row) => String(row?.name || "").trim() || String(row?.homepage || "").trim() || Number(row?.votingPowerAda || 0) > 0
    );
    if (hasMetadata) {
      return cachedRows;
    }
  }
  const rows = await fetchBlockfrostPoolFallbackRows(boundedLimit);
  const finalRows = boundedLimit > 0 ? rows.slice(0, boundedLimit) : rows;

  spoFallbackCache = { fetchedAt: now, rows: finalRows };
  return finalRows;
}

function triggerSpoFallbackRefresh(limit = 0) {
  if (spoFallbackRefreshPromise) return spoFallbackRefreshPromise;
  spoFallbackRefreshPromise = fetchSpoGovernanceFallbackRows(limit)
    .catch(() => [])
    .finally(() => {
      spoFallbackRefreshPromise = null;
    });
  return spoFallbackRefreshPromise;
}

function extractAmountFromActionNameLovelace(actionName) {
  const raw = String(actionName || "").trim();
  if (!raw) return 0;
  const m = raw.match(/[₳]\s*([0-9][0-9,]*(?:\.[0-9]+)?)(?:\s*([mMbB]))?/);
  if (!m) return 0;
  const base = Number(String(m[1] || "").replace(/,/g, ""));
  if (!Number.isFinite(base) || base <= 0) return 0;
  const suffix = String(m[2] || "").toLowerCase();
  let ada = base;
  if (suffix === "m") ada = base * 1_000_000;
  if (suffix === "b") ada = base * 1_000_000_000;
  return Math.round(ada * 1_000_000);
}

function extractTreasuryWithdrawalLovelaceFromProposal(info) {
  if (!info || typeof info !== "object") return 0;
  let total = 0;

  const metadata = info.metadataJson && typeof info.metadataJson === "object" ? info.metadataJson : null;
  const metadataWithdrawals = metadata?.body?.onChain?.withdrawals;
  if (Array.isArray(metadataWithdrawals)) {
    for (const row of metadataWithdrawals) {
      const amount = Number(row?.withdrawalAmount || 0);
      if (Number.isFinite(amount) && amount > 0) total += amount;
    }
  }

  if (total <= 0) {
    const gov = info.governanceDescription;
    const entries = Array.isArray(gov?.contents?.[0]) ? gov.contents[0] : [];
    for (const item of entries) {
      const amount = Number(Array.isArray(item) ? item[1] : 0);
      if (Number.isFinite(amount) && amount > 0) total += amount;
    }
  }

  if (total <= 0) total = extractAmountFromActionNameLovelace(info.actionName);
  return Number.isFinite(total) && total > 0 ? Math.round(total) : 0;
}

function loadNclCacheFromDisk() {
  if (!fs.existsSync(NCL_SNAPSHOT_PATH)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(NCL_SNAPSHOT_PATH, "utf8"));
    if (!parsed || typeof parsed !== "object") return;
    const fetchedAt = Number(parsed?.fetchedAt || 0);
    const byPeriod = parsed?.byPeriod && typeof parsed.byPeriod === "object" ? parsed.byPeriod : {};
    nclCache = {
      fetchedAt: Number.isFinite(fetchedAt) && fetchedAt > 0 ? fetchedAt : 0,
      byPeriod
    };
  } catch (error) {
    syncState.lastError = `Failed to read NCL snapshot: ${error.message}`;
  }
}

function saveNclCacheToDisk() {
  try {
    fs.writeFileSync(
      NCL_SNAPSHOT_PATH,
      JSON.stringify({
        schemaVersion: SNAPSHOT_SCHEMA_VERSION,
        fetchedAt: Number(nclCache.fetchedAt || 0),
        byPeriod: nclCache.byPeriod || {}
      })
    );
  } catch (error) {
    syncState.lastError = `Failed to write NCL snapshot: ${error.message}`;
  }
}

// CIP-1694 rule: a ratified treasury withdrawal is enacted exactly ONE epoch
// after ratification — no exception. Data sources (Blockfrost/Koios) can lag in
// reporting enacted_epoch, so once the ratified+1 boundary has passed we treat
// the withdrawal as enacted and derive its enacted epoch as ratifiedEpoch + 1.
function effectiveTreasuryEnactedEpoch(info, currentEpoch) {
  const dataEnacted = Number(info?.enactedEpoch || 0);
  if (dataEnacted > 0) return dataEnacted;
  const ratified = Number(info?.ratifiedEpoch || 0);
  const cur = Number(currentEpoch || 0);
  if (ratified > 0 && cur >= ratified + 1) return ratified + 1;
  return 0;
}

async function buildNclSummary(period) {
  const sourceSnapshot = pickBestSnapshotForApi(snapshot);
  // Treasury withdrawals are read from the LIVE snapshot so we never miss recent
  // ratifications — pickBestSnapshotForApi can fall back to a stale historical
  // snapshot (same reasoning as /api/treasury). This keeps the enacted-withdrawal
  // list in sync with the ratified list and the ratified+1 enactment rule.
  const liveSnapshot =
    snapshot && typeof snapshot === "object" && snapshot.proposalInfo ? snapshot : sourceSnapshot;
  const proposalInfo =
    liveSnapshot?.proposalInfo && typeof liveSnapshot.proposalInfo === "object"
      ? liveSnapshot.proposalInfo
      : {};

  const nclCurrentEpoch = Number(liveSnapshot?.latestEpoch || sourceSnapshot?.latestEpoch || 0);

  const withdrawals = Object.entries(proposalInfo)
    .map(([proposalId, info]) => ({ proposalId, info: info || {} }))
    .filter(({ info }) => {
      const governanceType = String(info?.governanceType || "").toLowerCase();
      const enactedEpoch = effectiveTreasuryEnactedEpoch(info, nclCurrentEpoch);
      return governanceType.includes("treasury") &&
        Number.isFinite(enactedEpoch) &&
        enactedEpoch >= period.startEpoch &&
        enactedEpoch <= period.endEpoch;
    })
    .map(({ proposalId, info }) => {
      const amountLovelace = extractTreasuryWithdrawalLovelaceFromProposal(info);
      return {
        proposalId: String(proposalId || ""),
        ratifiedEpoch: Number(info?.ratifiedEpoch || 0),
        enactedEpoch: effectiveTreasuryEnactedEpoch(info, nclCurrentEpoch),
        amountLovelace,
        amountAda: amountLovelace / 1_000_000,
        metaUrl: String(info?.metadataUrl || "").trim(),
        title: String(info?.actionName || "").trim() || "Untitled Proposal"
      };
    })
    .filter((row) => Number(row.amountLovelace || 0) > 0)
    .sort((a, b) => {
      const ea = Number(a?.enactedEpoch || 0);
      const eb = Number(b?.enactedEpoch || 0);
      if (eb !== ea) return eb - ea;
      return Number(b?.amountLovelace || 0) - Number(a?.amountLovelace || 0);
    });

  const totalLovelace = withdrawals.reduce((sum, row) => sum + Number(row.amountLovelace || 0), 0);
  const totalAda = totalLovelace / 1_000_000;
  const limitAda = Number(period.limitAda || 0);
  const limitLovelace = Math.round(limitAda * 1_000_000);
  const remainingLovelace = limitLovelace - totalLovelace;
  const remainingAda = remainingLovelace / 1_000_000;
  const usagePct = limitLovelace > 0 ? (totalLovelace / limitLovelace) * 100 : 0;

  const summary = {
    dataSource: NCL_DATA_SOURCE,
    snapshotGeneratedAt: sourceSnapshot?.generatedAt || null,
    period,
    totals: {
      withdrawnLovelace: totalLovelace,
      withdrawnAda: totalAda,
      limitLovelace,
      limitAda,
      remainingLovelace,
      remainingAda,
      usagePct
    },
    withdrawals
  };

  return summary;
}

async function fetchNclSummary(periodKey = "current", options = {}) {
  const period = NCL_PERIODS[periodKey] || NCL_PERIODS.current;
  const now = Date.now();
  const staleMs = 10 * 60 * 1000;
  const allowStale = options.allowStale !== false;
  const refreshInBackground = options.refreshInBackground !== false;
  const cached = nclCache.byPeriod[period.key];
  const isFresh = cached && now - Number(nclCache.fetchedAt || 0) < staleMs;
  const isCurrentVersion = String(cached?.dataSource || "") === NCL_DATA_SOURCE;
  if (isFresh && isCurrentVersion) return cached;
  if (cached && allowStale && isCurrentVersion) {
    if (refreshInBackground && !nclRefreshPromises[period.key]) {
      nclRefreshPromises[period.key] = buildNclSummary(period)
        .then((summary) => {
          nclCache.byPeriod[period.key] = summary;
          nclCache.fetchedAt = Date.now();
          saveNclCacheToDisk();
          return summary;
        })
        .catch(() => null)
        .finally(() => {
          delete nclRefreshPromises[period.key];
        });
    }
    return cached;
  }

  if (!nclRefreshPromises[period.key]) {
    nclRefreshPromises[period.key] = buildNclSummary(period)
      .then((summary) => {
        nclCache.byPeriod[period.key] = summary;
        nclCache.fetchedAt = Date.now();
        saveNclCacheToDisk();
        return summary;
      })
      .finally(() => {
        delete nclRefreshPromises[period.key];
      });
  }
  return nclRefreshPromises[period.key];
}

async function paginate(endpoint, count, maxPages) {
  let page = 1;
  const output = [];
  while (page <= maxPages) {
    const query = `${endpoint}${endpoint.includes("?") ? "&" : "?"}count=${count}&page=${page}&order=desc`;
    const chunk = await blockfrostGet(query);
    if (!Array.isArray(chunk) || chunk.length === 0) break;
    output.push(...chunk);
    if (chunk.length < count) break;
    page += 1;
  }
  return output;
}

async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let index = 0;
  async function worker() {
    while (true) {
      const current = index;
      index += 1;
      if (current >= items.length) return;
      results[current] = await mapper(items[current], current);
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(limit, items.length); i += 1) workers.push(worker());
  await Promise.all(workers);
  return results;
}

function loadSnapshotFromDisk() {
  if (!fs.existsSync(SNAPSHOT_PATH)) {
    const latestHistory = readLatestSnapshotFromHistory();
    if (latestHistory) {
      snapshot = withSnapshotNetwork({
        schemaVersion: SNAPSHOT_SCHEMA_VERSION,
        ...latestHistory
      });
    }
    return;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(SNAPSHOT_PATH, "utf8"));
    if (parsed && typeof parsed === "object" && Array.isArray(parsed.dreps) && snapshotMatchesConfiguredNetwork(parsed)) {
      snapshot = withSnapshotNetwork({
        schemaVersion: SNAPSHOT_SCHEMA_VERSION,
        ...parsed
      });
    } else if (parsed && typeof parsed === "object" && Array.isArray(parsed.dreps)) {
      syncState.lastError = `Snapshot network mismatch. Configured=${CONFIGURED_BLOCKFROST_NETWORK}, snapshot=${getSnapshotNetwork(parsed) || "missing"}. Rebuilding.`;
    }
    snapshot = pickBestSnapshotForApi(snapshot);
    patchMissingProposalEpochs(snapshot);
    backfillMissingProposalMetadata(snapshot).catch(() => null);
  } catch (error) {
    syncState.lastError = `Failed to read snapshot file: ${error.message}`;
    const latestHistory = readLatestSnapshotFromHistory();
    if (latestHistory) {
      snapshot = withSnapshotNetwork({
        schemaVersion: SNAPSHOT_SCHEMA_VERSION,
        ...latestHistory
      });
    }
  }
}

// Load the committed seed snapshot when no live snapshot is available.
// The seed is generated automatically every epoch by GitHub Actions so
// cold starts (ephemeral Render filesystem) never begin from empty.
function loadSeedSnapshot() {
  if (!fs.existsSync(SNAPSHOT_SEED_PATH)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(SNAPSHOT_SEED_PATH, "utf8"));
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.dreps)) return;
    if (!snapshotMatchesConfiguredNetwork(parsed)) return;
    snapshot = withSnapshotNetwork({ schemaVersion: SNAPSHOT_SCHEMA_VERSION, ...parsed });
    console.log(`Loaded seed snapshot (epoch ${parsed.latestEpoch || "?"}, generated ${parsed.generatedAt || "unknown"})`);
  } catch (error) {
    console.warn(`Could not load seed snapshot: ${error.message}`);
  }
}

async function fetchRemoteSnapshot(remoteUrl) {
  const url = String(remoteUrl || "").trim();
  if (!url) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SNAPSHOT_REMOTE_TIMEOUT_MS);
    let response;
    try {
      response = await fetch(url, { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) return null;
    const parsed = await response.json();
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.dreps)) return null;
    if (!snapshotMatchesConfiguredNetwork(parsed)) return null;
    return withSnapshotNetwork({
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      ...parsed
    });
  } catch {
    return null;
  }
}

function applyRemoteSnapshot(remoteSnapshot) {
  if (!remoteSnapshot || typeof remoteSnapshot !== "object") return false;
  snapshot = remoteSnapshot;
  refreshAllThresholdInfo(snapshot);
  saveSnapshotToDisk(snapshot);
  saveSeedSnapshotToDisk(snapshot);
  return true;
}

function ensureSnapshotHistoryDir() {
  if (!fs.existsSync(SNAPSHOT_HISTORY_DIR)) {
    fs.mkdirSync(SNAPSHOT_HISTORY_DIR, { recursive: true });
  }
}

function epochSnapshotFilename(epoch) {
  return `epoch-${Number(epoch)}.json`;
}

function listSnapshotHistoryFiles() {
  if (!fs.existsSync(SNAPSHOT_HISTORY_DIR)) return [];
  const files = fs.readdirSync(SNAPSHOT_HISTORY_DIR)
    .filter((name) => /^epoch-\d+\.json$/i.test(name))
    .map((name) => path.join(SNAPSHOT_HISTORY_DIR, name))
    .filter((full) => fs.existsSync(full))
    .map((full) => ({
      name: path.basename(full),
      fullPath: full,
      mtimeMs: fs.statSync(full).mtimeMs,
      epoch: Number((path.basename(full).match(/^epoch-(\d+)\.json$/i) || [])[1] || 0)
    }))
    .sort((a, b) => (b.epoch || 0) - (a.epoch || 0));
  return files;
}

function readSnapshotFromHistory(snapshotKey) {
  const key = String(snapshotKey || "").trim();
  if (!key || key.includes("..") || key.includes("/") || key.includes("\\")) return null;
  const fullPath = path.join(SNAPSHOT_HISTORY_DIR, key);
  if (!fs.existsSync(fullPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.dreps)) return null;
    if (!snapshotMatchesConfiguredNetwork(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function readLatestSnapshotFromHistory() {
  const files = listSnapshotHistoryFiles();
  for (const row of files) {
    const parsed = readSnapshotFromHistory(row.name);
    if (parsed) return parsed;
  }
  return null;
}

function snapshotHasGovernanceData(payload) {
  if (!payload || typeof payload !== "object") return false;
  const proposalCount = Object.keys(payload?.proposalInfo || {}).length;
  const drepCount = Array.isArray(payload?.dreps) ? payload.dreps.length : 0;
  const committeeCount = Array.isArray(payload?.committeeMembers) ? payload.committeeMembers.length : 0;
  return proposalCount > 0 && (drepCount > 0 || committeeCount > 0);
}

function snapshotHasDrepVotingPower(payload) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload?.dreps)) return false;
  const total = payload.dreps.reduce((sum, row) => sum + Number(row?.votingPowerAda || 0), 0);
  return Number.isFinite(total) && total > 0;
}

function snapshotActiveCommitteeCount(payload) {
  const rows = Array.isArray(payload?.committeeMembers) ? payload.committeeMembers : [];
  return rows.filter((row) => String(row?.status || "").toLowerCase() === "active").length;
}

function snapshotIsComplete(payload) {
  if (!payload || typeof payload !== "object") return false;
  if (!snapshotHasGovernanceData(payload)) return false;
  if (!snapshotHasDrepVotingPower(payload)) return false;
  if (Boolean(payload.partial)) return false;
  const skipped = Number(payload.skippedProposalCount || 0);
  const voteFetchErrors = Number(payload.voteFetchErrorCount || 0);
  if (skipped > 0 || voteFetchErrors > 0) return false;
  // Ensure proposalInfo is populated — if proposals exist but proposalInfo is
  // empty the snapshot was built by old code and needs a full rebuild.
  const proposalCount = Number(payload.proposalCount || 0);
  const proposalInfoCount = Object.keys(payload.proposalInfo || {}).length;
  if (proposalCount > 0 && proposalInfoCount < Math.floor(proposalCount * 0.5)) return false;
  return true;
}

function pickBestSnapshotForApi(primary) {
  const latestHistory = readLatestSnapshotFromHistory();
  if (!latestHistory) return primary;
  const primaryDrepCount = Array.isArray(primary?.dreps) ? primary.dreps.length : 0;
  const historyDrepCount = Array.isArray(latestHistory?.dreps) ? latestHistory.dreps.length : 0;
  const primaryActiveCc = snapshotActiveCommitteeCount(primary);
  const historyActiveCc = snapshotActiveCommitteeCount(latestHistory);
  const drepCoverageFloor = historyDrepCount > 0 ? Math.floor(historyDrepCount * 0.9) : 0;
  const primaryLooksGood =
    snapshotHasGovernanceData(primary) &&
    snapshotHasDrepVotingPower(primary) &&
    (historyDrepCount === 0 || primaryDrepCount >= drepCoverageFloor) &&
    (historyActiveCc === 0 || primaryActiveCc > 0);
  return primaryLooksGood ? primary : latestHistory;
}

// One id per committee member: the 28-byte hot key hash. Vote sources name
// the same member as bare hex or as a CIP-129 cc_hot1… id (29 bytes with a
// leading credential-type byte); both collapse to the hash.
function ccCanonicalId(value) {
  const raw = String(value || "").trim();
  if (/^[0-9a-f]{56}$/i.test(raw)) return raw.toLowerCase();
  if (raw.toLowerCase().startsWith("cc_hot")) {
    const hex = bech32IdToHex(raw);
    if (hex.length === 58) return hex.slice(2);
    if (hex.length === 56) return hex;
  }
  return raw;
}

// Rows that name the same member (by canonical id) become one row: the
// votes are joined (one per transaction), and the row with more fields
// filled wins each field.
function mergeCommitteeRows(rows) {
  const byId = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row) continue;
    const id = ccCanonicalId(row.id);
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, { ...row, id, votes: [...(row.votes || [])] });
      continue;
    }
    for (const [key, value] of Object.entries(row)) {
      if (key === "id" || key === "votes") continue;
      const current = existing[key];
      const empty = current === undefined || current === null || current === "" || (typeof current === "number" && Number.isNaN(current));
      if (empty && value !== undefined && value !== null && value !== "") existing[key] = value;
    }
    const seen = new Set(existing.votes.map((v) => `${v?.proposalId}|${String(v?.voteTxHash || "").toLowerCase()}`));
    for (const vote of row.votes || []) {
      const k = `${vote?.proposalId}|${String(vote?.voteTxHash || "").toLowerCase()}`;
      if (seen.has(k)) continue;
      seen.add(k);
      existing.votes.push(vote);
    }
    if (Number.isFinite(row.firstVoteBlockTime) && (!Number.isFinite(existing.firstVoteBlockTime) || row.firstVoteBlockTime < existing.firstVoteBlockTime)) {
      existing.firstVoteBlockTime = row.firstVoteBlockTime;
    }
  }
  return Array.from(byId.values());
}

// The committee roster as Koios reports it (committee_info), refreshed in
// the background so every served row carries the live credentials, expiry
// and authorization, whatever the snapshot's sync last saw.
const COMMITTEE_ROSTER_TTL_MS = Number(process.env.COMMITTEE_ROSTER_TTL_MS || 30 * 60 * 1000);
const committeeRoster = { at: 0, byHotHex: new Map(), promise: null };
function refreshCommitteeRoster() {
  if (committeeRoster.promise) return committeeRoster.promise;
  committeeRoster.promise = koiosGet("/committee_info")
    .then((rows) => {
      const info = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
      if (!info || !Array.isArray(info.members)) return;
      const byHotHex = new Map();
      for (const member of info.members) {
        const hotHex = String(member?.cc_hot_hex || "").toLowerCase() || ccCanonicalId(member?.cc_hot_id);
        if (/^[0-9a-f]{56}$/.test(hotHex)) byHotHex.set(hotHex, member);
      }
      committeeRoster.byHotHex = byHotHex;
      committeeRoster.at = Date.now();
    })
    .catch((error) => {
      console.warn(`[committee] roster refresh failed: ${error?.message || error}`);
    })
    .finally(() => { committeeRoster.promise = null; });
  return committeeRoster.promise;
}
function committeeRosterIsStale() {
  return Date.now() - committeeRoster.at > COMMITTEE_ROSTER_TTL_MS;
}

// Applies the live roster to a row: credentials, expiry, and whether the
// seat is active now. A member the roster no longer lists, or whose term
// has ended, is expired; a status the overrides fix (retired) is kept.
function applyCommitteeRoster(row, latestEpoch) {
  const out = { ...row };
  const hotHex = /^[0-9a-f]{56}$/.test(String(out.id || "")) ? String(out.id).toLowerCase() : String(out.hotHex || "").toLowerCase();
  const member = hotHex ? committeeRoster.byHotHex.get(hotHex) : null;
  const epoch = Number(latestEpoch || 0);
  if (member) {
    out.hotCredential = member.cc_hot_id || out.hotCredential || null;
    out.coldCredential = member.cc_cold_id || out.coldCredential || null;
    out.hotHex = String(member.cc_hot_hex || hotHex).toLowerCase();
    out.coldHex = String(member.cc_cold_hex || out.coldHex || "").toLowerCase() || null;
    const expiration = Number(member.expiration_epoch);
    if (Number.isFinite(expiration)) out.expirationEpoch = expiration;
    const authorized = String(member.status || "").toLowerCase() === "authorized";
    if (epoch > 0 && out.status !== "retired") {
      out.status = authorized && Number.isFinite(expiration) && expiration > epoch ? "active" : "expired";
    }
  } else if (committeeRoster.at > 0 && epoch > 0 && out.status === "active") {
    // Not on the roster any more: the seat ended.
    out.status = "expired";
  } else if (epoch > 0 && out.status === "active" && Number(out.expirationEpoch) > 0 && Number(out.expirationEpoch) <= epoch) {
    out.status = "expired";
  }
  return out;
}

// Seat start per cold credential, from the enacted "New committee" actions
// in the snapshot: the members an action ADDS (its member map, not its
// removal list) are seated at its enactment epoch, or the epoch after its
// ratification when enactment is not recorded yet. A credential seated by
// several actions (a re-election) keeps its earliest seat.
function committeeSeatStartsByColdHex(proposalInfo) {
  const starts = new Map();
  for (const info of Object.values(proposalInfo || {})) {
    if (!String(info?.governanceType || "").toLowerCase().includes("new committee")) continue;
    const enacted = Number(info?.enactedEpoch || 0);
    const ratified = Number(info?.ratifiedEpoch || 0);
    const start = enacted > 0 ? enacted : ratified > 0 ? ratified + 1 : 0;
    if (!(start > 0)) continue;
    const description = info?.governanceDescription;
    let added;
    if (description && String(description.tag || "") === "UpdateCommittee" && Array.isArray(description.contents) && description.contents[2] && typeof description.contents[2] === "object") {
      added = collectHexHashes(Object.keys(description.contents[2]));
    } else {
      added = collectHexHashes(description || {});
    }
    for (const hex of added) {
      const current = starts.get(hex);
      if (!Number.isFinite(current) || start < current) starts.set(hex, start);
    }
  }
  return starts;
}

// The epoch an action stopped taking votes: enacted, ratified, dropped or
// expired, else its expiry; null while it is still open.
function committeeProposalCloseEpoch(info) {
  const terminal = [info?.enactedEpoch, info?.ratifiedEpoch, info?.droppedEpoch, info?.expiredEpoch, info?.expirationEpoch]
    .map(Number).filter((x) => Number.isFinite(x) && x > 0);
  return terminal.length ? Math.min(...terminal) : null;
}

// The actions a committee member could vote on during the seat, the rule
// the dashboard applies too: CC votes count on every action but a motion of
// no confidence or a committee update; an action dropped before its expiry
// is not held against anyone; the action's voting window (submission to
// close) must reach past the seat's first epoch, so an action still open
// after the member was seated counts and one that closed in that first
// epoch (or before) belongs to the predecessor committee; and past the
// seat's end an action the member did not vote on counts only if it closed
// within the seat.
function committeeEligibleVoteCount(row, proposalInfo) {
  const start = Number(row?.seatStartEpoch || 0);
  const end = Number(row?.expirationEpoch || 0);
  const votedOn = new Set((row?.votes || []).map((v) => String(v?.proposalId || "")));
  let eligible = 0;
  for (const [proposalId, info] of Object.entries(proposalInfo || {})) {
    const type = String(info?.governanceType || "").toLowerCase();
    if (type.includes("no confidence") || type.includes("new committee")) continue;
    const dropped = Number(info?.droppedEpoch || 0);
    const expiration = Number(info?.expirationEpoch || 0);
    if (dropped > 0 && expiration > 0 && dropped < expiration) continue;
    const submitted = Number(info?.submittedEpoch || 0);
    const closeEpoch = committeeProposalCloseEpoch(info);
    // An action that closes in the seat's first epoch belongs to the
    // predecessor committee: the seat begins at that epoch's boundary and
    // the action is gone at the next, so it never had a full epoch here.
    if (start > 0 && closeEpoch && closeEpoch <= start) continue;
    if (end > 0 && submitted > 0 && submitted > end) continue;
    if (end > 0 && !votedOn.has(proposalId) && (!closeEpoch || closeEpoch > end)) continue;
    eligible += 1;
  }
  return Math.max(eligible, votedOn.size);
}

function normalizeCommitteeMembersForApi(rows, latestEpoch = 0, proposalInfo = null) {
  const input = mergeCommitteeRows(rows);
  const seatStarts = proposalInfo ? committeeSeatStartsByColdHex(proposalInfo) : null;
  return input.map((row) => {
    const out = applyCommitteeRoster(row, latestEpoch);
    if (!(Number(out.seatStartEpoch) > 0) && seatStarts && out.coldHex) {
      const start = seatStarts.get(String(out.coldHex).toLowerCase());
      if (Number.isFinite(start) && start > 0) out.seatStartEpoch = start;
    }
    if (!out.hotCredential) {
      const rowIdHex = String(out.id || "").trim().toLowerCase();
      const rowHotHex = String(out.hotHex || "").trim().toLowerCase();
      const mappedHot = CC_HOT_HEX_TO_HOT_CREDENTIAL[rowIdHex] || CC_HOT_HEX_TO_HOT_CREDENTIAL[rowHotHex] || "";
      if (mappedHot) out.hotCredential = mappedHot;
    }
    if (!out.coldCredential && out.hotCredential && CC_COLD_OVERRIDES_BY_HOT[out.hotCredential]) {
      out.coldCredential = CC_COLD_OVERRIDES_BY_HOT[out.hotCredential];
    }
    if (!out.name && out.hotCredential && CC_NAME_OVERRIDES_BY_HOT[out.hotCredential]) {
      out.name = CC_NAME_OVERRIDES_BY_HOT[out.hotCredential];
    }
    const hotKey = String(out.hotCredential || "").toLowerCase();
    const nameKey = String(out.name || "").trim().toLowerCase();
    const epochOverride = CC_EPOCH_OVERRIDES_BY_HOT[hotKey] || CC_EPOCH_OVERRIDES_BY_NAME[nameKey] || null;
    if (epochOverride) {
      if (!out.seatStartEpoch && Number.isFinite(Number(epochOverride.seatStartEpoch))) {
        out.seatStartEpoch = Number(epochOverride.seatStartEpoch);
      }
      if (!out.expirationEpoch && Number.isFinite(Number(epochOverride.expirationEpoch))) {
        out.expirationEpoch = Number(epochOverride.expirationEpoch);
      }
      if (!out.status && typeof epochOverride.status === "string" && epochOverride.status.trim()) {
        out.status = String(epochOverride.status).trim().toLowerCase();
      }
    }
    if (proposalInfo && Number(out.seatStartEpoch) > 0) {
      out.totalEligibleVotes = committeeEligibleVoteCount(out, proposalInfo);
    }
    return out;
  });
}

function saveSnapshotToDisk(payload) {
  const withSchema = withSnapshotNetwork({
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    ...payload
  });
  fs.writeFileSync(SNAPSHOT_PATH, JSON.stringify(withSchema));
}

function saveSeedSnapshotToDisk(payload) {
  const withSchema = withSnapshotNetwork({
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    ...payload
  });
  fs.writeFileSync(SNAPSHOT_SEED_PATH, JSON.stringify(withSchema));
}

async function enrichCommitteeRowsWithCgovRationale(rows, proposalInfo) {
  const committeeRows = Array.isArray(rows) ? rows : [];
  if (committeeRows.length === 0) return committeeRows;
  const infoById = proposalInfo && typeof proposalInfo === "object" ? proposalInfo : {};
  const proposalIds = new Set();
  for (const row of committeeRows) {
    for (const vote of Array.isArray(row?.votes) ? row.votes : []) {
      const proposalId = String(vote?.proposalId || "").trim();
      if (proposalId) proposalIds.add(proposalId);
    }
  }
  const lookupTasks = [];
  for (const proposalId of proposalIds) {
    const meta = infoById[proposalId];
    const txHash = String(meta?.txHash || "").trim();
    const certIndex = Number(meta?.certIndex);
    if (!txHash || !Number.isInteger(certIndex) || certIndex < 0) continue;
    lookupTasks.push({ proposalId, txHash, certIndex });
  }
  if (lookupTasks.length === 0) return committeeRows;

  const lookupByProposal = new Map();
  await mapLimit(lookupTasks, 6, async ({ proposalId, txHash, certIndex }) => {
    const lookup = await fetchCgovCommitteeVoteRationaleLookupForProposal(txHash, certIndex).catch(() => null);
    if (lookup instanceof Map && lookup.size > 0) lookupByProposal.set(proposalId, lookup);
  });
  if (lookupByProposal.size === 0) return committeeRows;
  return committeeRows.map((row) => {
    const voterCredential = String(row?.hotCredential || row?.id || "").trim().toLowerCase();
    const votes = Array.isArray(row?.votes) ? row.votes : [];
    const nextVotes = votes.map((vote) => {
      const proposalId = String(vote?.proposalId || "").trim();
      const lookup = lookupByProposal.get(proposalId);
      if (!lookup) return vote;
      const match = lookupCgovCommitteeVoteRationale(lookup, vote || {}, voterCredential);
      if (!match) return vote;
      return {
        ...vote,
        hasRationale: vote?.hasRationale === true ? true : Boolean(match.hasRationale),
        rationaleUrl: String(vote?.rationaleUrl || "").trim() || String(match.rationaleUrl || "").trim(),
        rationaleBodyLength: Math.max(Number(vote?.rationaleBodyLength || 0), Number(match.rationaleBodyLength || 0)),
        rationaleSectionCount: Math.max(Number(vote?.rationaleSectionCount || 0), Number(match.rationaleSectionCount || 0))
      };
    });
    return { ...row, votes: nextVotes };
  });
}

function loadVoteTxTimeCache() {
  if (!fs.existsSync(VOTE_TX_TIME_CACHE_PATH)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(VOTE_TX_TIME_CACHE_PATH, "utf8"));
    if (parsed && typeof parsed === "object") {
      voteTxTimeCache = parsed;
    }
  } catch (error) {
    syncState.lastError = `Failed to read tx time cache: ${error.message}`;
  }
}

function saveVoteTxTimeCache() {
  fs.writeFileSync(VOTE_TX_TIME_CACHE_PATH, JSON.stringify(voteTxTimeCache));
}

function loadVoteTxRationaleCache() {
  if (!fs.existsSync(VOTE_TX_RATIONALE_CACHE_PATH)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(VOTE_TX_RATIONALE_CACHE_PATH, "utf8"));
    if (parsed && typeof parsed === "object") {
      voteTxRationaleCache = parsed;
    }
  } catch (error) {
    syncState.lastError = `Failed to read tx rationale cache: ${error.message}`;
  }
}

function saveVoteTxRationaleCache() {
  fs.writeFileSync(VOTE_TX_RATIONALE_CACHE_PATH, JSON.stringify(voteTxRationaleCache));
}

function loadDrepMetaCache() {
  if (!fs.existsSync(DREP_META_CACHE_PATH)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(DREP_META_CACHE_PATH, "utf8"));
    if (parsed && typeof parsed === "object") drepMetaCache = parsed;
  } catch { /* ignore corrupt cache */ }
}

function saveDrepMetaCache() {
  try {
    fs.writeFileSync(DREP_META_CACHE_PATH, JSON.stringify(drepMetaCache));
  } catch { /* ignore write errors */ }
}

function looksLikeUrl(value) {
  const s = String(value || "").trim();
  if (!s) return false;
  return s.startsWith("ipfs://") || s.startsWith("http://") || s.startsWith("https://");
}

function parseTxRationaleFromMetadataRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  let hasTextSignal = false;
  const urls = [];
  const pushUrl = (value) => {
    const s = String(value || "").trim();
    if (!looksLikeUrl(s)) return;
    if (!urls.includes(s)) urls.push(s);
  };
  const walk = (node, keyHint = "") => {
    if (node === null || node === undefined) return;
    if (typeof node === "string") {
      const lowKey = String(keyHint || "").toLowerCase();
      const text = node.trim();
      if (looksLikeUrl(text)) pushUrl(text);
      if (
        text &&
        (lowKey.includes("rationale") ||
          lowKey.includes("motivation") ||
          lowKey.includes("reason") ||
          lowKey.includes("comment") ||
          lowKey.includes("summary") ||
          lowKey.includes("abstract")) &&
        text.length >= 24
      ) {
        hasTextSignal = true;
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, keyHint);
      return;
    }
    if (typeof node === "object") {
      for (const [k, v] of Object.entries(node)) {
        const key = String(k || "");
        const lowKey = key.toLowerCase();
        if (lowKey === "uri" && typeof v === "string" && looksLikeUrl(v)) {
          pushUrl(v);
        }
        walk(v, key);
      }
    }
  };
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const payload = row.json_metadata;
    walk(payload, "");
  }
  const rationaleUrl = urls[0] || "";
  const hasRationale = Boolean(rationaleUrl || hasTextSignal);
  return {
    hasRationale,
    rationaleUrl
  };
}

async function fetchTxRationaleFromBlockfrost(txHash) {
  const hash = String(txHash || "").trim().toLowerCase();
  if (!hash) return { hasRationale: false, rationaleUrl: "" };
  const cached = voteTxRationaleCache[hash];
  if (cached && typeof cached === "object") {
    return {
      hasRationale: Boolean(cached.hasRationale),
      rationaleUrl: String(cached.rationaleUrl || "")
    };
  }
  const rows = await blockfrostGet(`/txs/${hash}/metadata`).catch(() => []);
  const parsed = parseTxRationaleFromMetadataRows(rows);
  voteTxRationaleCache[hash] = {
    hasRationale: Boolean(parsed.hasRationale),
    rationaleUrl: String(parsed.rationaleUrl || ""),
    fetchedAt: Date.now()
  };
  return parsed;
}

function loadSpoProfileCache() {
  if (!fs.existsSync(SPO_PROFILE_CACHE_PATH)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(SPO_PROFILE_CACHE_PATH, "utf8"));
    if (parsed && typeof parsed === "object" && parsed.byPool && typeof parsed.byPool === "object") {
      spoProfileCache = { byPool: parsed.byPool };
    }
  } catch (error) {
    syncState.lastError = `Failed to read SPO profile cache: ${error.message}`;
  }
}

function saveSpoProfileCache() {
  try {
    fs.writeFileSync(SPO_PROFILE_CACHE_PATH, JSON.stringify(spoProfileCache));
    spoProfileDirty = false;
  } catch (error) {
    syncState.lastError = `Failed to write SPO profile cache: ${error.message}`;
  }
}

function classifySpoDelegationStatusFromDrepId(drepIdRaw) {
  const drepId = String(drepIdRaw || "").trim().toLowerCase();
  if (!drepId) return "Not delegated";
  if (drepId.includes("always_abstain")) return "Always abstain";
  if (drepId.includes("always_no_confidence") || drepId.includes("no_confidence")) return "Always no confidence";
  return "Delegated to DRep";
}

function mergeSpoDelegationFromProfile(rows) {
  for (const row of Array.isArray(rows) ? rows : []) {
    const poolId = String(row?.id || "").trim();
    if (!poolId) continue;
    const profile = spoProfileCache.byPool[poolId];
    if (!profile || typeof profile !== "object") continue;
    const drepRaw = String(profile.delegatedDrepLiteralRaw || profile.drepId || "").trim();
    const drepNorm = normalizeLiteral(drepRaw);
    const status = String(profile.delegationStatus || "").trim();
    if ((!row.delegatedDrepLiteralRaw || !row.delegatedDrepLiteral || !row.delegationStatus || row.delegationStatus === "Unknown") && (drepRaw || status)) {
      row.delegatedDrepLiteralRaw = drepRaw;
      row.delegatedDrepLiteral = drepNorm;
      row.delegationStatus = status || (drepRaw ? classifySpoDelegationStatus(drepNorm) : "Not delegated");
    }
  }
}

async function warmSpoDelegationFromKoios(rows) {
  const sourceRows = Array.isArray(rows) ? rows : [];
  if (sourceRows.length === 0) return;
  const poolIds = sourceRows.map((row) => String(row?.id || "").trim()).filter(Boolean);
  if (poolIds.length === 0) return;

  const byId = await fetchKoiosPoolInfoByIds(poolIds).catch(() => new Map());
  if (!(byId instanceof Map) || byId.size === 0) return;

  let changed = false;
  const rowById = new Map(
    sourceRows.map((row) => [String(row?.id || "").trim(), row]).filter(([id]) => Boolean(id))
  );
  for (const [poolId, info] of byId.entries()) {
    const drepRaw = String(info?.reward_addr_delegated_drep || "").trim();
    const drepNorm = normalizeLiteral(drepRaw);
    const rewardAccount = String(info?.reward_addr || "").trim();
    const status = drepRaw ? classifySpoDelegationStatus(drepNorm) : "Not delegated";
    const cached = spoProfileCache.byPool[poolId] || {};
    if (
      String(cached.rewardAccount || "") !== rewardAccount ||
      String(cached.drepId || "") !== drepRaw ||
      String(cached.delegatedDrepLiteralRaw || "") !== drepRaw ||
      String(cached.delegatedDrepLiteral || "") !== drepNorm ||
      String(cached.delegationStatus || "") !== status
    ) {
      spoProfileCache.byPool[poolId] = {
        ...cached,
        rewardAccount,
        drepId: drepRaw,
        delegatedDrepLiteralRaw: drepRaw,
        delegatedDrepLiteral: drepNorm,
        delegationStatus: status,
        fetchedAt: Date.now()
      };
      changed = true;
    }
    const row = rowById.get(poolId);
    if (row) {
      row.delegatedDrepLiteralRaw = drepRaw;
      row.delegatedDrepLiteral = drepNorm;
      row.delegationStatus = status;
    }
  }
  if (changed) {
    spoProfileDirty = true;
    saveSpoProfileCache();
  }
  spoDelegationWarmAt = Date.now();
}

function triggerSpoDelegationWarm(rows) {
  if (spoDelegationWarmPromise) return spoDelegationWarmPromise;
  spoDelegationWarmPromise = warmSpoDelegationFromKoios(rows)
    .catch(() => null)
    .finally(() => {
      spoDelegationWarmPromise = null;
    });
  return spoDelegationWarmPromise;
}

async function refreshSpoProfileForPool(poolId) {
  const id = String(poolId || "").trim();
  if (!id) return;
  const pool = await blockfrostGet(`/pools/${id}`).catch(() => null);
  const rewardAccount = String(pool?.reward_account || "").trim();
  let drepId = "";
  if (rewardAccount) {
    const account = await blockfrostGet(`/accounts/${rewardAccount}`).catch(() => null);
    drepId = String(account?.drep_id || "").trim();
  }
  spoProfileCache.byPool[id] = {
    ...(spoProfileCache.byPool[id] || {}),
    rewardAccount,
    drepId,
    delegatedDrepLiteralRaw: drepId,
    delegatedDrepLiteral: normalizeLiteral(drepId),
    delegationStatus: classifySpoDelegationStatusFromDrepId(drepId),
    fetchedAt: Date.now()
  };
  spoProfileDirty = true;
}

function queueSpoProfileRefresh(poolIds) {
  const freshMs = 24 * 60 * 60 * 1000;
  for (const raw of Array.isArray(poolIds) ? poolIds : []) {
    const id = String(raw || "").trim();
    if (!id) continue;
    const cached = spoProfileCache.byPool[id];
    const fetchedAt = Number(cached?.fetchedAt || 0);
    if (fetchedAt > 0 && Date.now() - fetchedAt < freshMs) continue;
    spoProfileRefreshQueue.add(id);
  }
  if (spoProfileRefreshPromise) return;
  spoProfileRefreshPromise = (async () => {
    try {
      const maxLookupsPerRun = 120;
      let done = 0;
      while (spoProfileRefreshQueue.size > 0 && done < maxLookupsPerRun) {
        const [id] = spoProfileRefreshQueue;
        if (!id) break;
        spoProfileRefreshQueue.delete(id);
        await refreshSpoProfileForPool(id).catch(() => null);
        done += 1;
      }
      if (spoProfileDirty) saveSpoProfileCache();
    } finally {
      spoProfileRefreshPromise = null;
      if (spoProfileRefreshQueue.size > 0) {
        setTimeout(() => queueSpoProfileRefresh([]), 500);
      }
    }
  })();
}

async function fetchEpochEndTimes(startEpoch, endEpoch) {
  const map = new Map();
  for (let epoch = startEpoch; epoch <= endEpoch; epoch += 1) {
    try {
      const row = await blockfrostGet(`/epochs/${epoch}`);
      const endTime = Number(row?.end_time || 0);
      if (Number.isFinite(endTime) && endTime > 0) map.set(epoch, endTime);
    } catch {
      map.set(epoch, 0);
    }
  }
  return map;
}

async function fetchDrepPowerForEpoch(epochNo) {
  const output = new Map();
  const limit = 1000;
  let offset = 0;
  const maxRows = 20000;
  while (offset < maxRows) {
    const query = `/drep_history?epoch_no=eq.${Number(epochNo)}&limit=${limit}&offset=${offset}`;
    const rows = await koiosGet(query).catch(() => []);
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const row of rows) {
      const id = String(row?.drep_id || "").trim();
      if (!id) continue;
      const ada = Number(row?.amount || 0) / 1_000_000;
      output.set(id, Number.isFinite(ada) ? Math.max(0, ada) : 0);
    }
    if (rows.length < limit) break;
    offset += rows.length;
  }
  return output;
}

async function fetchLatestChainEpoch() {
  const now = Date.now();
  if (latestChainEpochCache.value !== null && (now - latestChainEpochCache.cachedAt) < 10 * 60 * 1000) {
    return latestChainEpochCache.value;
  }
  const row = await blockfrostGet("/epochs/latest").catch(() => null);
  const epoch = Number(row?.epoch || 0);
  const result = Number.isFinite(epoch) && epoch > 0 ? epoch : null;
  if (result !== null) latestChainEpochCache = { value: result, cachedAt: now };
  return result;
}

async function fetchAllDrepIdsFromBlockfrost() {
  const ids = new Set();
  const pageSize = 100;
  let page = 1;
  while (page <= 100) {
    const rows = await blockfrostGet(`/governance/dreps?count=${pageSize}&page=${page}`).catch(() => []);
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const row of rows) {
      const id = String(row?.drep_id || "").trim();
      if (id) ids.add(id);
    }
    if (rows.length < pageSize) break;
    page += 1;
  }
  return ids;
}

function buildEpochScopedSnapshot(baseSnapshot, cutoffEpoch, cutoffUnix, drepPowerMap = null) {
  const proposalInfo = baseSnapshot?.proposalInfo || {};
  const scopedProposalEntries = Object.entries(proposalInfo).filter(([, info]) => {
    const epoch = Number(info?.submittedEpoch || 0);
    return Number.isFinite(epoch) && epoch > 0 ? epoch <= cutoffEpoch : true;
  });
  const proposalInfoScoped = Object.fromEntries(scopedProposalEntries);
  const includedProposalIds = new Set(scopedProposalEntries.map(([proposalId]) => proposalId));
  const inScopeVote = (vote) => {
    if (!includedProposalIds.has(vote.proposalId)) return false;
    const votedAt = Number(vote?.votedAtUnix || 0);
    if (Number.isFinite(cutoffUnix) && cutoffUnix > 0 && votedAt > 0) {
      return votedAt <= cutoffUnix;
    }
    return true;
  };

  const drepBaseById = new Map((baseSnapshot?.dreps || []).map((row) => [String(row.id || ""), row]));
  const drepIds = new Set([
    ...Array.from(drepBaseById.keys()),
    ...(drepPowerMap ? Array.from(drepPowerMap.keys()) : [])
  ]);
  const dreps = Array.from(drepIds)
    .map((id) => {
      const base = drepBaseById.get(id) || {
        id,
        name: "",
        transparencyScore: 20,
        consistency: 0,
        totalEligibleVotes: 0,
        firstVoteBlockTime: Number.MAX_SAFE_INTEGER,
        votingPowerAda: 0,
        profile: {
          name: "",
          bio: "",
          motivations: "",
          objectives: "",
          qualifications: "",
          email: "",
          imageUrl: "",
          references: []
        },
        votes: []
      };
      const powerAda = drepPowerMap && drepPowerMap.has(id) ? Number(drepPowerMap.get(id) || 0) : Number(base.votingPowerAda || 0);
      return {
        ...base,
        votingPowerAda: Number.isFinite(powerAda) ? Math.max(0, powerAda) : 0,
        votes: (base.votes || []).filter(inScopeVote)
      };
    })
    .sort((a, b) => Number(b.votingPowerAda || 0) - Number(a.votingPowerAda || 0));

  const committeeMembers = (baseSnapshot?.committeeMembers || [])
    .map((row) => ({
      ...row,
      votes: (row.votes || []).filter(inScopeVote)
    }))
    .filter((row) => row.votes.length > 0);

  const spos = (baseSnapshot?.spos || [])
    .map((row) => ({
      ...row,
      votes: (row.votes || []).filter(inScopeVote)
    }))
    .filter((row) => row.votes.length > 0);

  const specialDrepsBase = baseSnapshot?.specialDreps || {};
  const specialDreps = {
    alwaysAbstain: {
      id: SPECIAL_DREP_IDS.alwaysAbstain,
      active: true,
      votingPowerAda: drepPowerMap && drepPowerMap.has(SPECIAL_DREP_IDS.alwaysAbstain)
        ? Number(drepPowerMap.get(SPECIAL_DREP_IDS.alwaysAbstain) || 0)
        : Number(specialDrepsBase?.alwaysAbstain?.votingPowerAda || 0)
    },
    alwaysNoConfidence: {
      id: SPECIAL_DREP_IDS.alwaysNoConfidence,
      active: true,
      votingPowerAda: drepPowerMap && drepPowerMap.has(SPECIAL_DREP_IDS.alwaysNoConfidence)
        ? Number(drepPowerMap.get(SPECIAL_DREP_IDS.alwaysNoConfidence) || 0)
        : Number(specialDrepsBase?.alwaysNoConfidence?.votingPowerAda || 0)
    }
  };

  return {
    ...baseSnapshot,
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    historical: true,
    historicalKind: "epoch_cut",
    historicalCutoffEpoch: cutoffEpoch,
    generatedAt: baseSnapshot.generatedAt,
    latestEpoch: cutoffEpoch,
    proposalCount: Object.keys(proposalInfoScoped).length,
    scannedProposalCount: Object.keys(proposalInfoScoped).length,
    processedProposalCount: Object.keys(proposalInfoScoped).length,
    proposalInfo: proposalInfoScoped,
    specialDreps,
    dreps,
    committeeMembers,
    spos
  };
}

function detectLatestEpochFromSnapshot(baseSnapshot) {
  const latestFromSnapshot = Number(baseSnapshot?.latestEpoch || 0);
  const latestFromProposalInfo = Math.max(
    0,
    ...Object.values(baseSnapshot?.proposalInfo || {}).map((info) => Number(info?.submittedEpoch || 0) || 0)
  );
  return {
    latestFromSnapshot,
    latestFromProposalInfo,
    latest: Math.max(latestFromSnapshot, latestFromProposalInfo)
  };
}

async function backfillEpochSnapshotsFromCurrent(force = false) {
  if (epochBackfillState.running) return;
  const { latest } = detectLatestEpochFromSnapshot(snapshot);
  if (!Number.isFinite(latest) || latest < EPOCH_SNAPSHOT_START_EPOCH) return;
  epochBackfillState.running = true;
  epochBackfillState.lastStartedAt = new Date().toISOString();
  epochBackfillState.lastError = null;
  epochBackfillState.completedCount = 0;
  try {
    ensureSnapshotHistoryDir();
    const existing = new Set(listSnapshotHistoryFiles().map((row) => row.epoch));
    const targets = [];
    for (let epoch = EPOCH_SNAPSHOT_START_EPOCH; epoch <= latest; epoch += 1) {
      if (force || !existing.has(epoch)) targets.push(epoch);
    }
    const nowUnix = Math.floor(Date.now() / 1000);
    const endTimes = await fetchEpochEndTimes(EPOCH_SNAPSHOT_START_EPOCH, latest);
    const eligibleTargets = targets.filter((epoch) => {
      const endUnix = Number(endTimes.get(epoch) || 0);
      return Number.isFinite(endUnix) && endUnix > 0 && endUnix <= nowUnix;
    });
    epochBackfillState.targetCount = eligibleTargets.length;

    // Remove any history files for epochs that have not ended yet.
    for (const existingEpoch of existing) {
      if (!Number.isFinite(existingEpoch) || existingEpoch <= 0) continue;
      if (existingEpoch < EPOCH_SNAPSHOT_START_EPOCH || existingEpoch > latest) continue;
      const endUnix = Number(endTimes.get(existingEpoch) || 0);
      const ended = Number.isFinite(endUnix) && endUnix > 0 && endUnix <= nowUnix;
      if (ended) continue;
      try {
        const fullPath = path.join(SNAPSHOT_HISTORY_DIR, epochSnapshotFilename(existingEpoch));
        if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
      } catch {
        // Ignore cleanup errors; listing endpoint also filters by ended epochs.
      }
    }

    if (eligibleTargets.length === 0) {
      epochBackfillState.lastCompletedAt = new Date().toISOString();
      return;
    }

    for (const epoch of eligibleTargets) {
      const cutoffUnix = Number(endTimes.get(epoch) || 0);
      const drepPowerMap = await fetchDrepPowerForEpoch(epoch);
      const scoped = withSnapshotNetwork(buildEpochScopedSnapshot(snapshot, epoch, cutoffUnix, drepPowerMap));
      const filename = epochSnapshotFilename(epoch);
      const fullPath = path.join(SNAPSHOT_HISTORY_DIR, filename);
      fs.writeFileSync(fullPath, JSON.stringify(scoped));
      epochBackfillState.completedCount += 1;
    }
    epochBackfillState.lastCompletedAt = new Date().toISOString();
  } catch (error) {
    epochBackfillState.lastError = error.message || "Epoch backfill failed.";
  } finally {
    epochBackfillState.running = false;
  }
}

async function fetchSpecialDreps(force = false) {
  const now = Date.now();
  const hasCachedValue = specialDrepsCache.value && Object.keys(specialDrepsCache.value).length > 0;
  if (!force && hasCachedValue && now - specialDrepsCache.fetchedAt < SPECIAL_DREP_REFRESH_MS) {
    return specialDrepsCache.value;
  }
  if (!BLOCKFROST_API_KEY) {
    return specialDrepsCache.value || {};
  }

  const entries = await Promise.all(
    Object.entries(SPECIAL_DREP_IDS).map(async ([key, drepId]) => {
      try {
        const data = await blockfrostGet(`/governance/dreps/${encodeURIComponent(drepId)}`);
        return [
          key,
          {
            id: drepId,
            active: Boolean(data?.active),
            votingPowerAda: Math.floor(Number(data?.amount || 0) / 1_000_000)
          }
        ];
      } catch (error) {
        return [
          key,
          {
            id: drepId,
            active: false,
            votingPowerAda: 0
          }
        ];
      }
    })
  );

  const value = Object.fromEntries(entries);
  specialDrepsCache = { fetchedAt: now, value };
  return value;
}

// ---------------------------------------------------------------------------
// Incremental delta sync
// ---------------------------------------------------------------------------
// Merges only new data into an existing complete snapshot.  The full rebuild
// path is preserved and used on epoch boundaries / first boot.
//
// Strategy:
//   1. Fetch the current proposal list (cheap — usually 1–3 pages).
//   2. For each proposal, fetch votes page-by-page (newest first, desc order).
//      Stop pagination as soon as we hit a tx_hash we already stored.  For
//      brand-new proposals we fetch all votes as usual.
//   3. Merge new votes into the in-memory actor aggregates (drep/spo/cc).
//   4. Refetch DRep details ONLY for DReps that cast a new vote.
//   5. Recalculate scores for every actor touched.
//   6. Return a new snapshot object that is the existing snapshot plus deltas.
// ---------------------------------------------------------------------------
async function buildDeltaSnapshot(base) {
  const latestEpoch = await fetchLatestChainEpoch().catch(() => null);

  // Fetch current full proposal list (paginated, same as full sync).
  const proposalsAll = await paginate("/governance/proposals", PROPOSAL_PAGE_SIZE, PROPOSAL_MAX_PAGES);
  const proposals = PROPOSAL_SCAN_LIMIT > 0 ? proposalsAll.slice(0, PROPOSAL_SCAN_LIMIT) : proposalsAll;
  const currentProposalIds = new Set(proposals.map((p) => String(p?.id || "").trim()).filter(Boolean));
  for (const proposalId of Array.from(proposalDeltaPollState.keys())) {
    if (!currentProposalIds.has(proposalId)) {
      proposalDeltaPollState.delete(proposalId);
    }
  }

  syncState.totalProposals = proposalsAll.length;
  syncState.scannedProposals = proposals.length;
  syncState.processedProposals = 0;

  // Build mutable maps of actors keyed by id for fast in-place updates.
  const drepById = new Map((base.dreps || []).map((r) => [r.id, { ...r, votes: [...(r.votes || [])] }]));
  const spoById = new Map((base.spos || []).map((r) => [r.id, { ...r, votes: [...(r.votes || [])] }]));
  const ccById = new Map(mergeCommitteeRows(base.committeeMembers || []).map((r) => [r.id, { ...r, votes: [...(r.votes || [])] }]));
  const proposalInfo = { ...(base.proposalInfo || {}) };

  // Canonicalize to the currently indexed proposal set. This prevents stale
  // proposal IDs from older snapshots from persisting forever in delta mode.
  for (const pid of Object.keys(proposalInfo)) {
    if (!currentProposalIds.has(String(pid || "").trim())) delete proposalInfo[pid];
  }
  const pruneVotes = (mapObj) => {
    for (const actor of mapObj.values()) {
      actor.votes = (actor.votes || []).filter((vote) =>
        currentProposalIds.has(String(vote?.proposalId || "").trim())
      );
    }
  };
  pruneVotes(drepById);
  pruneVotes(spoById);
  pruneVotes(ccById);

  // Build lookup structures from the pruned snapshot so we can do O(1) checks.
  const existingProposalIds = new Set(Object.keys(proposalInfo));

  // Per-proposal: set of vote tx hashes we already know about (watermark).
  const knownVoteTxHashByProposal = new Map(); // proposalId -> Set<txHash>
  for (const actor of [...drepById.values(), ...spoById.values(), ...ccById.values()]) {
    for (const vote of (actor.votes || [])) {
      const pid = String(vote.proposalId || "");
      const txh = String(vote.voteTxHash || "").toLowerCase();
      if (!pid || !txh) continue;
      if (!knownVoteTxHashByProposal.has(pid)) knownVoteTxHashByProposal.set(pid, new Set());
      knownVoteTxHashByProposal.get(pid).add(txh);
    }
  }

  // Backfill any votes that were persisted with null votedAtUnix but whose
  // tx hash is now in the cache.  This is a no-op once all votes are patched.
  backfillVoteTimestampsFromCache(drepById.values(), proposalInfo);
  backfillVoteTimestampsFromCache(spoById.values(), proposalInfo);
  backfillVoteTimestampsFromCache(ccById.values(), proposalInfo);

  // Identify new proposals (not in existing snapshot) and known ones.
  const newProposals = proposals.filter((p) => !existingProposalIds.has(p.id));
  const knownProposals = proposals.filter((p) => existingProposalIds.has(p.id));

  // We only need to check for new votes on known proposals that are still
  // "open" (not expired/dropped/ratified). Use proposalInfo outcome for this.
  // NOTE: outcomeFromProposal() returns "pending" for open proposals, which
  // titleCase() stores as "Pending" — so we must include "pending" here too.
  const activeKnownProposals = knownProposals.filter((p) => {
    const info = proposalInfo[p.id];
    if (!info) return true; // unknown state — check anyway
    const outcome = String(info.outcome || "").toLowerCase();
    return outcome === "" || outcome === "open" || outcome === "unknown" || outcome === "pending";
  });

  // --- Phase 1: Handle new proposals (full treatment, same as buildFullSnapshot) ---
  let newProposalSkips = 0;
  const newProposalMeta = new Map(); // proposalId -> { blockTime, hasXVotes }

  for (let start = 0; start < newProposals.length; start += SYNC_BATCH_SIZE) {
    const batch = newProposals.slice(start, start + SYNC_BATCH_SIZE);
    const batchIds = batch.map((p) => p.id);
    const [koiosSummaryByProposal, koiosVoteLookupByProposal, koiosSpoVoteLookupByProposal] = await Promise.all([
      fetchKoiosVotingSummariesByProposalIds(batchIds).catch(() => new Map()),
      fetchKoiosVoteRationaleLookupsForProposals(batchIds).catch(() => new Map()),
      fetchKoiosSpoVoteRationaleLookupsForProposals(batchIds).catch(() => new Map())
    ]);

    const detailRows = await mapLimit(batch, SYNC_CONCURRENCY, async (proposal) => {
      const safeId = encodeURIComponent(proposal.id);
      try {
        const [detail, rawMetadata, txInfo] = await Promise.all([
          blockfrostGet(`/governance/proposals/${safeId}`),
          blockfrostGet(`/governance/proposals/${safeId}/metadata`).catch(() => null),
          blockfrostGet(`/txs/${proposal.tx_hash}`).catch(() => null)
        ]);
        const metadata = await enrichProposalMetadataWithIpfsFallback(rawMetadata);
        const koiosVotingSummary = koiosSummaryByProposal.get(proposal.id) || null;
        const koiosVoteLookup = new Map(koiosVoteLookupByProposal.get(proposal.id) || []);
        const spoKoiosLookup = koiosSpoVoteLookupByProposal.get(proposal.id) || null;
        if (spoKoiosLookup instanceof Map) {
          for (const [key, value] of spoKoiosLookup.entries()) {
            if (!koiosVoteLookup.has(key)) koiosVoteLookup.set(key, value);
          }
          if (spoKoiosLookup.__unresolved && !koiosVoteLookup.__unresolved) {
            koiosVoteLookup.__unresolved = true;
          }
        }
        const votes = await paginate(`/governance/proposals/${safeId}/votes`, PROPOSAL_VOTES_PAGE_SIZE, PROPOSAL_VOTES_MAX_PAGES).catch(() => []);
        return { proposalId: proposal.id, detail, metadata, txInfo, koiosVotingSummary, koiosVoteLookup, votes };
      } catch {
        newProposalSkips += 1;
        return null;
      }
    });

    const epochParams = null; // thresholds already in existing snapshot; skip for delta
    for (const row of detailRows.filter(Boolean)) {
      const outcome = outcomeFromProposal(row.detail);
      const governanceType = row.detail?.governance_type || "unknown";
      const text = extractProposalNameAndRationale(row.proposalId, row.detail, row.metadata);
      const blockTime = Number(row.txInfo?.block_time || 0);
      const drepVotes = row.votes.filter((v) => normalizeVoteRole(v.voter_role) === "drep");
      const committeeVotes = row.votes.filter((v) => normalizeVoteRole(v.voter_role) === "constitutional_committee");
      const spoVotes = row.votes.filter((v) => normalizeVoteRole(v.voter_role) === "stake_pool");

      let cgovCommitteeLookup = null;
      if (CC_RATIONALE_USE_CGOV_FALLBACK && committeeVotes.length > 0) {
        cgovCommitteeLookup = await fetchCgovCommitteeVoteRationaleLookupForProposal(row.detail?.tx_hash, row.detail?.cert_index).catch(() => null);
      }
      let cgovDrepLookup = null;
      if (DREP_RATIONALE_USE_CGOV_FALLBACK && drepVotes.length > 0) {
        cgovDrepLookup = await fetchCgovDrepVoteRationaleLookupForProposal(row.detail?.tx_hash, row.detail?.cert_index).catch(() => null);
      }
      let cgovSpoLookup = null;
      if (SPO_RATIONALE_USE_CGOV_FALLBACK && spoVotes.length > 0) {
        cgovSpoLookup = await fetchCgovSpoVoteRationaleLookupForProposal(row.detail?.tx_hash, row.detail?.cert_index).catch(() => null);
      }

      const nomosModel = buildNomosModelFromKoiosSummary(row.koiosVotingSummary);
      const voteStatsByRole = tallyVotesByRole(row.votes);

      proposalInfo[row.proposalId] = {
        actionName: text.actionName,
        rationale: text.rationaleText,
        metadataJson: row.metadata?.json_metadata || null,
        metadataUrl: row.metadata?.url || null,
        metadataHash: row.metadata?.hash || null,
        governanceType: titleCase(governanceType),
        outcome: titleCase(outcome),
        submittedAtUnix: blockTime || null,
        submittedAt: blockTime ? new Date(blockTime * 1000).toISOString() : null,
        submittedEpoch: row.detail?.block_epoch || Number(row.koiosVotingSummary?.epoch_no || 0) || (blockTime > 0 ? 208 + Math.floor((blockTime - 1596059091) / 432000) : null),
        txHash: row.detail?.tx_hash || null,
        certIndex: row.detail?.cert_index ?? null,
        depositAda: row.detail?.deposit ? Math.floor(Number(row.detail.deposit) / 1_000_000) : 0,
        returnAddress: row.detail?.return_address || "",
        expirationEpoch: row.detail?.expiration ?? null,
        ratifiedEpoch: row.detail?.ratified_epoch ?? null,
        enactedEpoch: row.detail?.enacted_epoch ?? null,
        droppedEpoch: row.detail?.dropped_epoch ?? null,
        expiredEpoch: row.detail?.expired_epoch ?? null,
        governanceDescription: row.detail?.governance_description || null,
        koiosVotingSummary: row.koiosVotingSummary || null,
        nomosModel,
        thresholdInfo: null, // omit for delta; full rebuild computes this
        voteStats: voteStatsByRole
      };

      newProposalMeta.set(row.proposalId, { blockTime, hasDrepVotes: drepVotes.length > 0, hasCommitteeVotes: committeeVotes.length > 0, hasSpoVotes: spoVotes.length > 0 });

      // Merge votes for new proposals into actor maps
      for (const vote of drepVotes) {
        const drepId = vote.voter;
        if (!drepById.has(drepId)) {
          drepById.set(drepId, { id: drepId, name: "", status: "unknown", active: null, retired: null, expired: null, activeEpoch: null, lastActiveEpoch: null, hasScript: null, transparencyScore: 20, consistency: 0, totalEligibleVotes: proposals.length, firstVoteBlockTime: Number.MAX_SAFE_INTEGER, votingPowerAda: 0, profile: { name: "", bio: "", motivations: "", objectives: "", qualifications: "", email: "", imageUrl: "", references: [] }, votes: [], _dirty: true });
        }
        const drep = drepById.get(drepId);
        drep._dirty = true;
        drep.firstVoteBlockTime = Math.min(drep.firstVoteBlockTime, blockTime || Number.MAX_SAFE_INTEGER);
        const koiosVote = lookupKoiosVoteRationale(row.koiosVoteLookup, vote);
        const cgovVote = lookupCgovDrepVoteRationale(cgovDrepLookup, drepId, vote.tx_hash);
        const cgovHasRationale = Boolean(cgovVote?.hasRationale);
        const cgovRationaleUrl = String(cgovVote?.rationaleUrl || "").trim();
        const votedAt = Number(voteTxTimeCache[vote.tx_hash] || vote.block_time || 0);
        upsertActorVoteByProposal(drep.votes, { proposalId: row.proposalId, vote: titleCase(vote.vote), outcome: titleCase(outcome), voteTxHash: vote.tx_hash || "", hasRationale: resolveRationalePresence(vote, koiosVote, row.koiosVoteLookup) || cgovHasRationale, rationaleUrl: getVoteRationaleUrl(vote) || koiosVote?.rationaleUrl || cgovRationaleUrl || "", voterRole: normalizeVoteRole(vote.voter_role), responseHours: blockTime > 0 && votedAt >= blockTime ? (votedAt - blockTime) / 3600 : null, votedAtUnix: votedAt || null, votedAt: votedAt ? new Date(votedAt * 1000).toISOString() : null });
      }

      for (const vote of committeeVotes) {
        const memberId = ccCanonicalId(vote.voter);
        if (!ccById.has(memberId)) {
          ccById.set(memberId, { id: memberId, name: "", transparencyScore: null, consistency: 0, totalEligibleVotes: proposals.length, firstVoteBlockTime: Number.MAX_SAFE_INTEGER, votingPowerAda: 0, koiosVoterId: "", votes: [], _dirty: true });
        }
        const member = ccById.get(memberId);
        member._dirty = true;
        member.firstVoteBlockTime = Math.min(member.firstVoteBlockTime, blockTime || Number.MAX_SAFE_INTEGER);
        const koiosVote = lookupKoiosVoteRationale(row.koiosVoteLookup, vote);
        const cgovVote = lookupCgovCommitteeVoteRationale(cgovCommitteeLookup, vote);
        const cgovHasRationale = Boolean(cgovVote?.hasRationale);
        const cgovRationaleUrl = String(cgovVote?.rationaleUrl || "").trim();
        const votedAt = Number(voteTxTimeCache[vote.tx_hash] || vote.block_time || 0);
        if (!member.koiosVoterId && typeof koiosVote?.koiosVoterId === "string") member.koiosVoterId = koiosVote.koiosVoterId.trim();
        upsertActorVoteByProposal(member.votes, { proposalId: row.proposalId, vote: titleCase(vote.vote), outcome: titleCase(outcome), voteTxHash: vote.tx_hash || "", hasRationale: resolveRationalePresence(vote, koiosVote, row.koiosVoteLookup) || cgovHasRationale, rationaleUrl: getVoteRationaleUrl(vote) || koiosVote?.rationaleUrl || cgovRationaleUrl || "", rationaleBodyLength: Number(cgovVote?.rationaleBodyLength || 0), rationaleSectionCount: Number(cgovVote?.rationaleSectionCount || 0), voterRole: normalizeVoteRole(vote.voter_role), responseHours: blockTime > 0 && votedAt >= blockTime ? (votedAt - blockTime) / 3600 : null, votedAtUnix: votedAt || null, votedAt: votedAt ? new Date(votedAt * 1000).toISOString() : null });
      }

      for (const vote of spoVotes) {
        const poolId = vote.voter;
        if (!spoById.has(poolId)) {
          spoById.set(poolId, { id: poolId, name: "", homepage: "", status: "registered", delegatedDrepLiteralRaw: "", delegatedDrepLiteral: "", delegationStatus: "Not delegated", transparencyScore: null, consistency: 0, totalEligibleVotes: proposals.length, firstVoteBlockTime: Number.MAX_SAFE_INTEGER, votingPowerAda: null, votes: [], _dirty: true });
        }
        const pool = spoById.get(poolId);
        pool._dirty = true;
        pool.firstVoteBlockTime = Math.min(pool.firstVoteBlockTime, blockTime || Number.MAX_SAFE_INTEGER);
        const koiosVote = lookupKoiosVoteRationale(row.koiosVoteLookup, vote);
        const txHash = String(vote.tx_hash || "").toLowerCase();
        const cachedTxRationale = txHash ? voteTxRationaleCache[txHash] : null;
        const cgovVote = lookupCgovSpoVoteRationale(cgovSpoLookup, vote);
        const cgovHasRationale = Boolean(cgovVote?.hasRationale);
        const cgovRationaleUrl = String(cgovVote?.rationaleUrl || "").trim();
        const cachedHasRationale = cachedTxRationale ? Boolean(cachedTxRationale.hasRationale) : false;
        const cachedRationaleUrl = cachedTxRationale ? String(cachedTxRationale.rationaleUrl || "") : "";
        const votedAt = Number(voteTxTimeCache[vote.tx_hash] || vote.block_time || 0);
        upsertActorVoteByProposal(pool.votes, { proposalId: row.proposalId, vote: titleCase(vote.vote), outcome: titleCase(outcome), voteTxHash: vote.tx_hash || "", hasRationale: resolveRationalePresence(vote, koiosVote, row.koiosVoteLookup) || cachedHasRationale || cgovHasRationale, rationaleUrl: getVoteRationaleUrl(vote) || koiosVote?.rationaleUrl || cachedRationaleUrl || cgovRationaleUrl || "", voterRole: normalizeVoteRole(vote.voter_role), responseHours: blockTime > 0 && votedAt >= blockTime ? (votedAt - blockTime) / 3600 : null, votedAtUnix: votedAt || null, votedAt: votedAt ? new Date(votedAt * 1000).toISOString() : null });
      }

      syncState.processedProposals += 1;
    }
  }

  // --- Phase 2: Check active known proposals for new votes (watermark-based) ---
  const newlyActiveDrepIds = new Set();

  // Pre-filter: skip proposals still within their poll interval BEFORE firing Koios calls,
  // so we never pay for a Koios batch fetch for proposals we'd immediately skip anyway.
  const nowMsPhase2 = Date.now();
  const proposalsNeedingCheck = [];
  for (const p of activeKnownProposals) {
    const proposalId = String(p?.id || "").trim();
    const pollState = proposalDeltaPollState.get(proposalId) || null;
    if (pollState && Number.isFinite(pollState.lastCheckedAt) && pollState.lastCheckedAt > 0) {
      const hasRecentActivity =
        Number.isFinite(pollState.lastNewVotesAt) &&
        pollState.lastNewVotesAt > 0 &&
        (nowMsPhase2 - pollState.lastNewVotesAt) <= DELTA_PROPOSAL_RECENT_WINDOW_MS;
      const minInterval = hasRecentActivity ? DELTA_PROPOSAL_RECENT_POLL_MS : DELTA_PROPOSAL_IDLE_POLL_MS;
      if (nowMsPhase2 - pollState.lastCheckedAt < minInterval) {
        syncState.processedProposals += 1;
        continue;
      }
    }
    proposalsNeedingCheck.push(p);
  }

  for (let start = 0; start < proposalsNeedingCheck.length; start += SYNC_BATCH_SIZE) {
    const batch = proposalsNeedingCheck.slice(start, start + SYNC_BATCH_SIZE);
    const batchIds = batch.map((p) => p.id);

    const [koiosVoteLookupByProposal, koiosSpoVoteLookupByProposal] = await Promise.all([
      fetchKoiosVoteRationaleLookupsForProposals(batchIds).catch(() => new Map()),
      fetchKoiosSpoVoteRationaleLookupsForProposals(batchIds).catch(() => new Map())
    ]);

    await mapLimit(batch, SYNC_CONCURRENCY, async (proposal) => {
      const proposalId = String(proposal?.id || "").trim();
      const nowMs = Date.now();
      const pollState = proposalDeltaPollState.get(proposalId) || null;

      const safeId = encodeURIComponent(proposal.id);
      const watermark = knownVoteTxHashByProposal.get(proposal.id) || new Set();
      const koiosVoteLookup = new Map(koiosVoteLookupByProposal.get(proposal.id) || []);
      const spoKoiosLookup = koiosSpoVoteLookupByProposal.get(proposal.id) || null;
      if (spoKoiosLookup instanceof Map) {
        for (const [key, value] of spoKoiosLookup.entries()) {
          if (!koiosVoteLookup.has(key)) koiosVoteLookup.set(key, value);
        }
      }

      const currentOutcome = titleCase(String(proposalInfo[proposal.id]?.outcome || ""));
      const proposalBlockTime = Number(proposalInfo[proposal.id]?.submittedAtUnix || 0);

      // Paginate ALL votes, skipping tx hashes we already know.
      // Do NOT stop at the first known hash: a re-vote can sit BELOW newer
      // votes from other actors that are already in the watermark, so an
      // early stop would skip it forever.
      const newVotes = [];
      let page = 1;
      while (page <= PROPOSAL_VOTES_MAX_PAGES) {
        const query = `/governance/proposals/${safeId}/votes?count=${PROPOSAL_VOTES_PAGE_SIZE}&page=${page}&order=desc`;
        const chunk = await blockfrostGet(query).catch(() => []);
        if (!Array.isArray(chunk) || chunk.length === 0) break;
        for (const vote of chunk) {
          const txh = String(vote.tx_hash || "").toLowerCase();
          if (watermark.has(txh)) continue;
          newVotes.push(vote);
        }
        if (chunk.length < PROPOSAL_VOTES_PAGE_SIZE) break;
        page += 1;
      }

      if (newVotes.length === 0) {
        proposalDeltaPollState.set(proposalId, {
          lastCheckedAt: nowMs,
          lastNewVotesAt: Number(pollState?.lastNewVotesAt || 0)
        });
        syncState.processedProposals += 1;
        return;
      }

      // Fetch tx timestamps for new vote hashes we don't have yet.
      const newTxHashes = newVotes.map((v) => String(v.tx_hash || "").toLowerCase()).filter((h) => h && !voteTxTimeCache[h]);
      for (const txHash of newTxHashes) {
        try {
          const tx = await blockfrostGet(`/txs/${txHash}`);
          voteTxTimeCache[txHash] = Number(tx.block_time || 0);
        } catch {
          voteTxTimeCache[txHash] = 0;
        }
      }
      if (newTxHashes.length > 0) saveVoteTxTimeCache();

      // Also fetch proposal detail to update outcome if it changed.
      const freshDetail = await blockfrostGet(`/governance/proposals/${safeId}`).catch(() => null);
      if (freshDetail) {
        const freshOutcome = titleCase(outcomeFromProposal(freshDetail));
        if (proposalInfo[proposal.id]) {
          const current = proposalInfo[proposal.id] || {};
          const nextExpirationEpoch =
            freshDetail.expiration !== undefined ? freshDetail.expiration : current.expirationEpoch;
          const nextRatifiedEpoch =
            freshDetail.ratified_epoch !== undefined ? freshDetail.ratified_epoch : current.ratifiedEpoch;
          const nextEnactedEpoch =
            freshDetail.enacted_epoch !== undefined ? freshDetail.enacted_epoch : current.enactedEpoch;
          const nextDroppedEpoch =
            freshDetail.dropped_epoch !== undefined ? freshDetail.dropped_epoch : current.droppedEpoch;
          const nextExpiredEpoch =
            freshDetail.expired_epoch !== undefined ? freshDetail.expired_epoch : current.expiredEpoch;
          proposalInfo[proposal.id] = {
            ...current,
            outcome: freshOutcome,
            expirationEpoch: nextExpirationEpoch,
            ratifiedEpoch: nextRatifiedEpoch,
            enactedEpoch: nextEnactedEpoch,
            droppedEpoch: nextDroppedEpoch,
            expiredEpoch: nextExpiredEpoch
          };
        }
      }

      // Merge new votes into actor maps.
      const drepVotes = newVotes.filter((v) => normalizeVoteRole(v.voter_role) === "drep");
      const committeeVotes = newVotes.filter((v) => normalizeVoteRole(v.voter_role) === "constitutional_committee");
      const spoVotes = newVotes.filter((v) => normalizeVoteRole(v.voter_role) === "stake_pool");

      // Track which voter+proposal combos we've seen first in this desc-order batch.
      // The first occurrence per voter is the most recently cast vote.
      const seenDrepProposalFirst = new Set();

      for (const vote of drepVotes) {
        const drepId = vote.voter;
        const voterProposalKey = `${drepId}:${proposal.id}`;
        const isFirst = !seenDrepProposalFirst.has(voterProposalKey);
        if (isFirst) seenDrepProposalFirst.add(voterProposalKey);
        const votedAt = Number(voteTxTimeCache[vote.tx_hash] || vote.block_time || 0);
        if (!drepById.has(drepId)) {
          drepById.set(drepId, { id: drepId, name: "", status: "unknown", active: null, retired: null, expired: null, activeEpoch: null, lastActiveEpoch: null, hasScript: null, transparencyScore: 20, consistency: 0, totalEligibleVotes: proposals.length, firstVoteBlockTime: proposalBlockTime || Number.MAX_SAFE_INTEGER, votingPowerAda: 0, profile: { name: "", bio: "", motivations: "", objectives: "", qualifications: "", email: "", imageUrl: "", references: [] }, votes: [], _dirty: true });
        }
        const drep = drepById.get(drepId);
        drep._dirty = true;
        drep.firstVoteBlockTime = Math.min(drep.firstVoteBlockTime, proposalBlockTime || Number.MAX_SAFE_INTEGER);
        newlyActiveDrepIds.add(drepId);
        const koiosVote = lookupKoiosVoteRationale(koiosVoteLookup, vote);
        upsertActorVoteByProposal(drep.votes, { proposalId: proposal.id, vote: titleCase(vote.vote), outcome: currentOutcome, voteTxHash: vote.tx_hash || "", hasRationale: resolveRationalePresence(vote, koiosVote, koiosVoteLookup), rationaleUrl: getVoteRationaleUrl(vote) || koiosVote?.rationaleUrl || "", voterRole: normalizeVoteRole(vote.voter_role), responseHours: proposalBlockTime > 0 && votedAt >= proposalBlockTime ? (votedAt - proposalBlockTime) / 3600 : null, votedAtUnix: votedAt || null, votedAt: votedAt ? new Date(votedAt * 1000).toISOString() : null }, isFirst);
      }

      const seenCcProposalFirst = new Set();
      for (const vote of committeeVotes) {
        const memberId = ccCanonicalId(vote.voter);
        const ccKey = `${memberId}:${proposal.id}`;
        const isFirstCc = !seenCcProposalFirst.has(ccKey);
        if (isFirstCc) seenCcProposalFirst.add(ccKey);
        const votedAt = Number(voteTxTimeCache[vote.tx_hash] || vote.block_time || 0);
        if (!ccById.has(memberId)) {
          ccById.set(memberId, { id: memberId, name: "", transparencyScore: null, consistency: 0, totalEligibleVotes: proposals.length, firstVoteBlockTime: proposalBlockTime || Number.MAX_SAFE_INTEGER, votingPowerAda: 0, koiosVoterId: "", votes: [], _dirty: true });
        }
        const member = ccById.get(memberId);
        member._dirty = true;
        member.firstVoteBlockTime = Math.min(member.firstVoteBlockTime, proposalBlockTime || Number.MAX_SAFE_INTEGER);
        const koiosVote = lookupKoiosVoteRationale(koiosVoteLookup, vote);
        if (!member.koiosVoterId && typeof koiosVote?.koiosVoterId === "string") member.koiosVoterId = koiosVote.koiosVoterId.trim();
        upsertActorVoteByProposal(member.votes, { proposalId: proposal.id, vote: titleCase(vote.vote), outcome: currentOutcome, voteTxHash: vote.tx_hash || "", hasRationale: resolveRationalePresence(vote, koiosVote, koiosVoteLookup), rationaleUrl: getVoteRationaleUrl(vote) || koiosVote?.rationaleUrl || "", rationaleBodyLength: 0, rationaleSectionCount: 0, voterRole: normalizeVoteRole(vote.voter_role), responseHours: proposalBlockTime > 0 && votedAt >= proposalBlockTime ? (votedAt - proposalBlockTime) / 3600 : null, votedAtUnix: votedAt || null, votedAt: votedAt ? new Date(votedAt * 1000).toISOString() : null }, isFirstCc);
      }

      const seenSpoProposalFirst = new Set();
      for (const vote of spoVotes) {
        const poolId = vote.voter;
        const spoKey = `${poolId}:${proposal.id}`;
        const isFirstSpo = !seenSpoProposalFirst.has(spoKey);
        if (isFirstSpo) seenSpoProposalFirst.add(spoKey);
        const votedAt = Number(voteTxTimeCache[vote.tx_hash] || vote.block_time || 0);
        if (!spoById.has(poolId)) {
          spoById.set(poolId, { id: poolId, name: "", homepage: "", status: "registered", delegatedDrepLiteralRaw: "", delegatedDrepLiteral: "", delegationStatus: "Not delegated", transparencyScore: null, consistency: 0, totalEligibleVotes: proposals.length, firstVoteBlockTime: proposalBlockTime || Number.MAX_SAFE_INTEGER, votingPowerAda: null, votes: [], _dirty: true });
        }
        const pool = spoById.get(poolId);
        pool._dirty = true;
        pool.firstVoteBlockTime = Math.min(pool.firstVoteBlockTime, proposalBlockTime || Number.MAX_SAFE_INTEGER);
        const koiosVote = lookupKoiosVoteRationale(koiosVoteLookup, vote);
        const txHash = String(vote.tx_hash || "").toLowerCase();
        const cachedTxRationale = txHash ? voteTxRationaleCache[txHash] : null;
        const cachedHasRationale = cachedTxRationale ? Boolean(cachedTxRationale.hasRationale) : false;
        const cachedRationaleUrl = cachedTxRationale ? String(cachedTxRationale.rationaleUrl || "") : "";
        upsertActorVoteByProposal(pool.votes, { proposalId: proposal.id, vote: titleCase(vote.vote), outcome: currentOutcome, voteTxHash: vote.tx_hash || "", hasRationale: resolveRationalePresence(vote, koiosVote, koiosVoteLookup) || cachedHasRationale, rationaleUrl: getVoteRationaleUrl(vote) || koiosVote?.rationaleUrl || cachedRationaleUrl || "", voterRole: normalizeVoteRole(vote.voter_role), responseHours: proposalBlockTime > 0 && votedAt >= proposalBlockTime ? (votedAt - proposalBlockTime) / 3600 : null, votedAtUnix: votedAt || null, votedAt: votedAt ? new Date(votedAt * 1000).toISOString() : null }, isFirstSpo);
      }

      if (proposalInfo[proposal.id]) {
        proposalInfo[proposal.id] = {
          ...proposalInfo[proposal.id],
          voteStats: buildProposalVoteStatsFromActorMaps(proposal.id, drepById, ccById, spoById)
        };
      }

      proposalDeltaPollState.set(proposalId, {
        lastCheckedAt: nowMs,
        lastNewVotesAt: nowMs
      });

      syncState.processedProposals += 1;
    });
  }

  // --- Phase 3: Refresh DRep details only for DReps with new votes ---
  const drepIdsToRefresh = Array.from(newlyActiveDrepIds);
  const drepMetadataPayloadCache = new Map();
  for (let start = 0; start < drepIdsToRefresh.length; start += SYNC_BATCH_SIZE) {
    const batch = drepIdsToRefresh.slice(start, start + SYNC_BATCH_SIZE);
    await mapLimit(batch, SYNC_CONCURRENCY, async (drepId) => {
      const nowMs = Date.now();
      const lastRefreshAt = Number(drepProfileRefreshState.get(drepId) || 0);
      if (lastRefreshAt > 0 && nowMs - lastRefreshAt < DREP_PROFILE_REFRESH_MIN_MS) {
        return;
      }
      const safeId = encodeURIComponent(drepId);
      const [details, metadata] = await Promise.allSettled([
        blockfrostGet(`/governance/dreps/${safeId}`),
        blockfrostGet(`/governance/dreps/${safeId}/metadata`)
      ]);
      const row = drepById.get(drepId);
      if (!row) return;
      if (details.status === "fulfilled") {
        row.votingPowerAda = Math.floor(Number(details.value.amount || 0) / 1_000_000);
        const active = details.value?.active === true;
        const retired = details.value?.retired === true;
        const expired = details.value?.expired === true;
        row.active = active;
        row.retired = retired;
        row.expired = expired;
        row.activeEpoch = Number(details.value?.active_epoch || 0) || null;
        row.lastActiveEpoch = Number(details.value?.last_active_epoch || 0) || null;
        row.hasScript = details.value?.has_script === true;
        row.status = retired ? "retired" : expired ? "expired" : active ? "active" : "inactive";
      }
      if (metadata.status === "fulfilled") {
        row.transparencyScore = computeTransparencyScore(metadata.value);
        row.profile = await resolveDrepProfileFromMetadataEnvelope(metadata.value, drepMetadataPayloadCache);
        row.name = resolveName(metadata.value.json_metadata, row.id);
        if (!row.name && row.profile?.name) row.name = row.profile.name;
        if (!row.name) row.name = await resolveDrepNameFromMetadataEnvelope(metadata.value, new Map(), drepMetadataPayloadCache);
      }
      if (details.status === "fulfilled" || metadata.status === "fulfilled") {
        drepProfileRefreshState.set(drepId, nowMs);
      }
    });
  }

  // --- Phase 3b: Refresh voting power for DReps stuck at 0 ---
  // DReps that voted while their power was 0 (e.g. newly registered, epoch not yet snapshotted)
  // are never picked up by Phase 3 because they have no new votes. Refresh them here so their
  // power updates as soon as Blockfrost has it, without waiting for them to vote again.
  const zeroPowerDrepIds = Array.from(drepById.values())
    .filter((row) => Number(row.votingPowerAda || 0) === 0 && !newlyActiveDrepIds.has(row.id))
    .map((row) => row.id);
  for (let start = 0; start < zeroPowerDrepIds.length; start += SYNC_BATCH_SIZE) {
    const batch = zeroPowerDrepIds.slice(start, start + SYNC_BATCH_SIZE);
    await mapLimit(batch, SYNC_CONCURRENCY, async (drepId) => {
      const safeId = encodeURIComponent(drepId);
      const details = await blockfrostGet(`/governance/dreps/${safeId}`).catch(() => null);
      if (!details) return;
      const row = drepById.get(drepId);
      if (!row) return;
      const power = Math.floor(Number(details.amount || 0) / 1_000_000);
      if (power === 0) return;
      row.votingPowerAda = power;
      const active = details.active === true;
      const retired = details.retired === true;
      const expired = details.expired === true;
      row.active = active;
      row.retired = retired;
      row.expired = expired;
      row.activeEpoch = Number(details.active_epoch || 0) || null;
      row.lastActiveEpoch = Number(details.last_active_epoch || 0) || null;
      row.hasScript = details.has_script === true;
      row.status = retired ? "retired" : expired ? "expired" : active ? "active" : "inactive";
    });
  }

  // --- Phase 3c: Periodic status/VP refresh for top DReps by voting power ---
  // A DRep who retires (or expires) without casting new votes is never touched by
  // Phase 3, so their stale "active" status keeps their voting power counted.
  // Refresh the top-N DReps on a fixed interval so retirements surface quickly.
  const TOP_DREP_STATUS_REFRESH_MS = Number(process.env.TOP_DREP_STATUS_REFRESH_MS || 60 * 60 * 1000);
  const TOP_DREP_STATUS_COUNT = Number(process.env.TOP_DREP_STATUS_COUNT || 500);
  const nowMsPhase3c = Date.now();
  if (nowMsPhase3c - lastTopDrepStatusRefreshAt >= TOP_DREP_STATUS_REFRESH_MS) {
    lastTopDrepStatusRefreshAt = nowMsPhase3c;
    const topDrepIds = Array.from(drepById.values())
      .filter((row) => !String(row.id || "").startsWith("drep_always"))
      .sort((a, b) => Number(b.votingPowerAda || 0) - Number(a.votingPowerAda || 0))
      .slice(0, TOP_DREP_STATUS_COUNT)
      .map((row) => row.id);
    let statusChanges = 0;
    for (let start = 0; start < topDrepIds.length; start += SYNC_BATCH_SIZE) {
      const batch = topDrepIds.slice(start, start + SYNC_BATCH_SIZE);
      await mapLimit(batch, SYNC_CONCURRENCY, async (drepId) => {
        const safeId = encodeURIComponent(drepId);
        const details = await blockfrostGet(`/governance/dreps/${safeId}`).catch(() => null);
        if (!details) return;
        const row = drepById.get(drepId);
        if (!row) return;
        row.votingPowerAda = Math.floor(Number(details.amount || 0) / 1_000_000);
        const active = details.active === true;
        const retired = details.retired === true;
        const expired = details.expired === true;
        row.active = active;
        row.retired = retired;
        row.expired = expired;
        row.activeEpoch = Number(details.active_epoch || 0) || null;
        row.lastActiveEpoch = Number(details.last_active_epoch || 0) || null;
        row.hasScript = details.has_script === true;
        const nextStatus = retired ? "retired" : expired ? "expired" : active ? "active" : "inactive";
        if (row.status !== nextStatus) {
          statusChanges += 1;
          console.log(`[status-refresh] ${row.name || row.id}: ${row.status} -> ${nextStatus}`);
        }
        row.status = nextStatus;
      });
    }
    console.log(`[status-refresh] refreshed top ${topDrepIds.length} dreps, ${statusChanges} status change(s)`);
  }

  // --- Phase 4: Reassemble snapshot arrays ---
  const dreps = Array.from(drepById.values()).map((row) => {
    // Strip internal _dirty flag
    const { _dirty, ...clean } = row;
    return clean;
  });
  dreps.sort((a, b) => b.votingPowerAda - a.votingPowerAda);

  const committeeMembers = Array.from(ccById.values()).map((row) => {
    const { _dirty, ...clean } = row;
    return clean;
  });
  committeeMembers.sort((a, b) => b.votes.length - a.votes.length);
  await enrichCommitteeVotesWithQualitySignals(committeeMembers);

  const spos = Array.from(spoById.values()).map((row) => {
    const { _dirty, ...clean } = row;
    return clean;
  });
  spos.sort((a, b) => {
    const voteDelta = b.votes.length - a.votes.length;
    if (voteDelta !== 0) return voteDelta;
    return Number(b.votingPowerAda || 0) - Number(a.votingPowerAda || 0);
  });

  // Inherit epoch-boundary fields from the base snapshot (unchanged in a delta).
  return {
    ...base,
    generatedAt: new Date().toISOString(),
    latestEpoch: latestEpoch || base.latestEpoch,
    proposalCount: proposalsAll.length,
    scannedProposalCount: proposals.length,
    processedProposalCount: syncState.processedProposals,
    skippedProposalCount: newProposalSkips,
    voteFetchErrorCount: 0,
    proposalInfo,
    dreps,
    committeeMembers,
    spos,
    partial: false
  };
}

async function buildFullSnapshot() {
  const proposalsAll = await paginate("/governance/proposals", PROPOSAL_PAGE_SIZE, PROPOSAL_MAX_PAGES);
  const proposals = PROPOSAL_SCAN_LIMIT > 0 ? proposalsAll.slice(0, PROPOSAL_SCAN_LIMIT) : proposalsAll;
  const epochParams = await blockfrostGet("/epochs/latest/parameters").catch(() => null);
  const latestEpoch = await blockfrostGet("/epochs/latest").then((x) => Number(x?.epoch || 0)).catch(() => 0);
  const currentDrepPowerMap = latestEpoch > 0 ? await fetchDrepPowerForEpoch(latestEpoch).catch(() => new Map()) : new Map();
  const allDrepIds = await fetchAllDrepIdsFromBlockfrost().catch(() => new Set());
  const koiosCommitteeInfo = await koiosGet("/committee_info")
    .then((rows) => (Array.isArray(rows) && rows.length > 0 ? rows[0] : null))
    .catch(() => null);
  const thresholdContext = buildThresholdContext(epochParams);
  const blockEpochCache = new Map();

  async function getBlockEpoch(blockHash) {
    const key = String(blockHash || "");
    if (!key) return null;
    if (blockEpochCache.has(key)) return blockEpochCache.get(key);
    const block = await blockfrostGet(`/blocks/${key}`).catch(() => null);
    const epoch = Number(block?.epoch || 0);
    const value = Number.isFinite(epoch) && epoch > 0 ? epoch : null;
    blockEpochCache.set(key, value);
    return value;
  }

  const proposalInfoById = {};
  const proposalMetadataById = new Map();
  const proposalMetaById = new Map();
  const drepAggregate = new Map();
  const committeeAggregate = new Map();
  const spoAggregate = new Map();
  let skippedProposalCount = 0;
  let voteFetchErrorCount = 0;

  syncState.totalProposals = proposalsAll.length;
  syncState.scannedProposals = proposals.length;
  syncState.processedProposals = 0;

  for (let start = 0; start < proposals.length; start += SYNC_BATCH_SIZE) {
    const batch = proposals.slice(start, start + SYNC_BATCH_SIZE);
    const batchProposalIds = batch.map((proposal) => proposal.id);
    const [koiosSummaryByProposal, koiosVoteLookupByProposal, koiosSpoVoteLookupByProposal] = await Promise.all([
      fetchKoiosVotingSummariesByProposalIds(batchProposalIds).catch(() => new Map()),
      fetchKoiosVoteRationaleLookupsForProposals(batchProposalIds).catch(() => new Map()),
      fetchKoiosSpoVoteRationaleLookupsForProposals(batchProposalIds).catch(() => new Map())
    ]);
    const detailRows = await mapLimit(batch, SYNC_CONCURRENCY, async (proposal) => {
      const safeId = encodeURIComponent(proposal.id);
      try {
        const [detail, rawMetadata, txInfo] = await Promise.all([
          blockfrostGet(`/governance/proposals/${safeId}`),
          blockfrostGet(`/governance/proposals/${safeId}/metadata`).catch(() => null),
          blockfrostGet(`/txs/${proposal.tx_hash}`).catch(() => null)
        ]);
        const metadata = await enrichProposalMetadataWithIpfsFallback(rawMetadata);
        const koiosVotingSummary = koiosSummaryByProposal.get(proposal.id) || null;
        const koiosVoteLookup = new Map(koiosVoteLookupByProposal.get(proposal.id) || []);
        const spoKoiosLookup = koiosSpoVoteLookupByProposal.get(proposal.id) || null;
        if (spoKoiosLookup instanceof Map) {
          for (const [key, value] of spoKoiosLookup.entries()) {
            if (!koiosVoteLookup.has(key)) koiosVoteLookup.set(key, value);
          }
          if (spoKoiosLookup.__unresolved && !koiosVoteLookup.__unresolved) {
            koiosVoteLookup.__unresolved = true;
          }
        }
        const votes = await paginate(`/governance/proposals/${safeId}/votes`, PROPOSAL_VOTES_PAGE_SIZE, PROPOSAL_VOTES_MAX_PAGES)
          .catch(() => {
            voteFetchErrorCount += 1;
            return [];
          });
        return {
          proposalId: proposal.id,
          detail,
          metadata,
          blockTime: Number(txInfo?.block_time || 0),
          blockEpoch: await getBlockEpoch(txInfo?.block),
          koiosVotingSummary,
          koiosVoteLookup,
          votes
        };
      } catch (error) {
        skippedProposalCount += 1;
        return null;
      }
    });

    for (const row of detailRows.filter(Boolean)) {
      const outcome = outcomeFromProposal(row.detail);
      const governanceType = row.detail?.governance_type || "unknown";
      const text = extractProposalNameAndRationale(row.proposalId, row.detail, row.metadata);
      const drepVotes = row.votes.filter((vote) => normalizeVoteRole(vote.voter_role) === "drep");
      const committeeVotes = row.votes.filter((vote) => normalizeVoteRole(vote.voter_role) === "constitutional_committee");
      const spoVotes = row.votes.filter((vote) => normalizeVoteRole(vote.voter_role) === "stake_pool");
      let cgovCommitteeLookup = null;
      if (CC_RATIONALE_USE_CGOV_FALLBACK && committeeVotes.length > 0) {
        cgovCommitteeLookup = await fetchCgovCommitteeVoteRationaleLookupForProposal(
          row.detail?.tx_hash,
          row.detail?.cert_index
        ).catch(() => null);
      }
      let cgovDrepLookup = null;
      if (DREP_RATIONALE_USE_CGOV_FALLBACK && drepVotes.length > 0) {
        cgovDrepLookup = await fetchCgovDrepVoteRationaleLookupForProposal(
          row.detail?.tx_hash,
          row.detail?.cert_index
        ).catch(() => null);
      }
      let cgovSpoLookup = null;
      if (SPO_RATIONALE_USE_CGOV_FALLBACK && spoVotes.length > 0) {
        cgovSpoLookup = await fetchCgovSpoVoteRationaleLookupForProposal(
          row.detail?.tx_hash,
          row.detail?.cert_index
        ).catch(() => null);
      }
      const thresholdInfo = resolveThresholdInfo(row.detail?.governance_type, row.detail?.governance_description, thresholdContext);
      const voteStatsByRole = tallyVotesByRole(row.votes);
      const nomosModel = buildNomosModelFromKoiosSummary(row.koiosVotingSummary);

      proposalMetaById.set(row.proposalId, {
        blockTime: row.blockTime,
        hasDrepVotes: drepVotes.length > 0,
        hasCommitteeVotes: committeeVotes.length > 0,
        hasSpoVotes: spoVotes.length > 0
      });
      proposalMetadataById.set(row.proposalId, row.metadata || null);
      proposalInfoById[row.proposalId] = {
        actionName: text.actionName,
        rationale: text.rationaleText,
        metadataJson: row.metadata?.json_metadata || null,
        metadataUrl: row.metadata?.url || null,
        metadataHash: row.metadata?.hash || null,
        governanceType: titleCase(governanceType),
        outcome: titleCase(outcome),
        submittedAtUnix: row.blockTime || null,
        submittedAt: row.blockTime ? new Date(row.blockTime * 1000).toISOString() : null,
        submittedEpoch: row.blockEpoch || Number(row.koiosVotingSummary?.epoch_no || 0) || (row.blockTime > 0 ? 208 + Math.floor((row.blockTime - 1596059091) / 432000) : null),
        txHash: row.detail?.tx_hash || null,
        certIndex: row.detail?.cert_index ?? null,
        depositAda: row.detail?.deposit ? Math.floor(Number(row.detail.deposit) / 1_000_000) : 0,
        returnAddress: row.detail?.return_address || "",
        expirationEpoch: row.detail?.expiration ?? null,
        ratifiedEpoch: row.detail?.ratified_epoch ?? null,
        enactedEpoch: row.detail?.enacted_epoch ?? null,
        droppedEpoch: row.detail?.dropped_epoch ?? null,
        expiredEpoch: row.detail?.expired_epoch ?? null,
        governanceDescription: row.detail?.governance_description || null,
        koiosVotingSummary: row.koiosVotingSummary || null,
        nomosModel,
        thresholdInfo,
        voteStats: voteStatsByRole
      };

      const DEBUG_DREP = "drep1ygtxcscvznhs2nqap9u8gtxa0dx0l6q5zhsqqlw46enwh8cttd07h";
      for (const vote of drepVotes) {
        const drepId = vote.voter;
        if (drepId === DEBUG_DREP) {
          console.log(`[re-vote debug] proposal=${row.proposalId} vote=${vote.vote} tx=${vote.tx_hash} block_time=${vote.block_time} block_height=${vote.block_height}`);
        }
        if (!drepAggregate.has(drepId)) {
          drepAggregate.set(drepId, {
            id: drepId,
            name: "",
            status: "unknown",
            active: null,
            retired: null,
            expired: null,
            activeEpoch: null,
            lastActiveEpoch: null,
            hasScript: null,
            transparencyScore: 20,
            consistency: 0,
            totalEligibleVotes: proposals.length,
            firstVoteBlockTime: Number.MAX_SAFE_INTEGER,
            votingPowerAda: 0,
            profile: {
              name: "",
              bio: "",
              motivations: "",
              objectives: "",
              qualifications: "",
              email: "",
              imageUrl: "",
              references: []
            },
            votesByProposal: new Map()
          });
        }
        const drep = drepAggregate.get(drepId);
        drep.firstVoteBlockTime = Math.min(drep.firstVoteBlockTime, row.blockTime || Number.MAX_SAFE_INTEGER);
        const voteBlockTime = Number(vote.block_time || 0);
        const existingEntry = drep.votesByProposal.get(row.proposalId);
        const existingBlockTime = Number(existingEntry?.votedAtUnix || 0);
        // Always process rationale data for every vote cast, even if it won't be the active vote
        const koiosVote = lookupKoiosVoteRationale(row.koiosVoteLookup, vote);
        const cgovVote = lookupCgovDrepVoteRationale(cgovDrepLookup, drepId, vote.tx_hash);
        const cgovHasRationale = Boolean(cgovVote?.hasRationale);
        const cgovRationaleUrl = String(cgovVote?.rationaleUrl || "").trim();
        const cgovRationaleText = cleanPlainText(String(cgovVote?.rationaleText || "").trim());
        if (cgovHasRationale || cgovRationaleText) {
          const pvKey = `${row.proposalId}|${String(drepId || "").trim().toLowerCase()}`;
          drepRationaleByProposalVoter.set(pvKey, {
            hasRationale: true,
            rationaleUrl: cgovRationaleUrl,
            rationaleText: cgovRationaleText
          });
        }
        const voteTxHash = String(vote.tx_hash || "").trim().toLowerCase();
        if (voteTxHash && (cgovHasRationale || cgovRationaleText)) {
          voteTxRationaleCache[voteTxHash] = {
            ...(voteTxRationaleCache[voteTxHash] && typeof voteTxRationaleCache[voteTxHash] === "object"
              ? voteTxRationaleCache[voteTxHash]
              : {}),
            hasRationale: cgovHasRationale || Boolean(cgovRationaleText),
            rationaleUrl: cgovRationaleUrl || String(voteTxRationaleCache[voteTxHash]?.rationaleUrl || ""),
            rationaleText: cgovRationaleText || String(voteTxRationaleCache[voteTxHash]?.rationaleText || ""),
            fetchedAt: Date.now()
          };
        }
        // Store the most recent vote (highest block_time) as the active entry.
        // Track all casts in voteHistory so the full record is preserved.
        const voteEntry = {
          proposalId: row.proposalId,
          vote: titleCase(vote.vote),
          outcome: titleCase(outcome),
          voteTxHash: vote.tx_hash,
          votedAtUnix: voteBlockTime || null,
          hasRationale: resolveRationalePresence(vote, koiosVote, row.koiosVoteLookup) || cgovHasRationale,
          rationaleUrl: getVoteRationaleUrl(vote) || koiosVote?.rationaleUrl || cgovRationaleUrl || "",
          voterRole: normalizeVoteRole(vote.voter_role)
        };
        if (!existingEntry || voteBlockTime > existingBlockTime) {
          // Carry forward the voteHistory from the entry being replaced
          voteEntry.voteHistory = [
            ...(existingEntry?.voteHistory || (existingEntry ? [existingEntry] : [])),
          ];
          drep.votesByProposal.set(row.proposalId, voteEntry);
        } else {
          // This is an earlier vote — append it to the active entry's history
          if (!existingEntry.voteHistory) existingEntry.voteHistory = [];
          existingEntry.voteHistory.push(voteEntry);
        }
      }

      for (const vote of committeeVotes) {
        const memberId = ccCanonicalId(vote.voter);
        if (!committeeAggregate.has(memberId)) {
          committeeAggregate.set(memberId, {
            id: memberId,
            name: "",
            transparencyScore: null,
            consistency: 0,
            totalEligibleVotes: proposals.length,
            firstVoteBlockTime: Number.MAX_SAFE_INTEGER,
            votingPowerAda: 0,
            koiosVoterId: "",
            votesByProposal: new Map()
          });
        }
        const member = committeeAggregate.get(memberId);
        member.firstVoteBlockTime = Math.min(member.firstVoteBlockTime, row.blockTime || Number.MAX_SAFE_INTEGER);
        const ccVoteBlockTime = Number(vote.block_time || 0);
        const ccExisting = member.votesByProposal.get(row.proposalId);
        const ccExistingBlockTime = Number(ccExisting?.votedAtUnix || 0);
        const koiosVote = lookupKoiosVoteRationale(row.koiosVoteLookup, vote);
        const cgovVote = lookupCgovCommitteeVoteRationale(cgovCommitteeLookup, vote);
        const cgovHasRationale = Boolean(cgovVote?.hasRationale);
        const cgovRationaleUrl = String(cgovVote?.rationaleUrl || "").trim();
        if (!member.koiosVoterId && typeof koiosVote?.koiosVoterId === "string") {
          member.koiosVoterId = koiosVote.koiosVoterId.trim();
        }
        const resolvedHasRationale = resolveRationalePresence(vote, koiosVote, row.koiosVoteLookup);
        const ccEntry = {
          proposalId: row.proposalId,
          vote: titleCase(vote.vote),
          outcome: titleCase(outcome),
          voteTxHash: vote.tx_hash,
          votedAtUnix: ccVoteBlockTime || null,
          hasRationale: resolvedHasRationale || cgovHasRationale,
          rationaleUrl: getVoteRationaleUrl(vote) || koiosVote?.rationaleUrl || cgovRationaleUrl || "",
          rationaleBodyLength: Number(cgovVote?.rationaleBodyLength || 0),
          rationaleSectionCount: Number(cgovVote?.rationaleSectionCount || 0),
          voterRole: normalizeVoteRole(vote.voter_role)
        };
        if (!ccExisting || ccVoteBlockTime > ccExistingBlockTime) {
          ccEntry.voteHistory = [...(ccExisting?.voteHistory || (ccExisting ? [ccExisting] : []))];
          member.votesByProposal.set(row.proposalId, ccEntry);
        } else {
          if (!ccExisting.voteHistory) ccExisting.voteHistory = [];
          ccExisting.voteHistory.push(ccEntry);
        }
      }

      for (const vote of spoVotes) {
        const poolId = vote.voter;
        if (!spoAggregate.has(poolId)) {
          spoAggregate.set(poolId, {
            id: poolId,
            name: "",
            homepage: "",
            status: "registered",
            delegatedDrepLiteralRaw: "",
            delegatedDrepLiteral: "",
            delegationStatus: "Not delegated",
            transparencyScore: null,
            consistency: 0,
            totalEligibleVotes: proposals.length,
            firstVoteBlockTime: Number.MAX_SAFE_INTEGER,
            votingPowerAda: null,
            votesByProposal: new Map()
          });
        }
        const pool = spoAggregate.get(poolId);
        pool.firstVoteBlockTime = Math.min(pool.firstVoteBlockTime, row.blockTime || Number.MAX_SAFE_INTEGER);
        const spoVoteBlockTime = Number(vote.block_time || 0);
        const spoExisting = pool.votesByProposal.get(row.proposalId);
        const spoExistingBlockTime = Number(spoExisting?.votedAtUnix || 0);
        const koiosVote = lookupKoiosVoteRationale(row.koiosVoteLookup, vote);
        const txHash = String(vote.tx_hash || "").trim().toLowerCase();
        const cachedTxRationale = txHash ? voteTxRationaleCache[txHash] : null;
        const cachedHasRationale =
          cachedTxRationale && typeof cachedTxRationale === "object"
            ? Boolean(cachedTxRationale.hasRationale)
            : false;
        const cachedRationaleUrl =
          cachedTxRationale && typeof cachedTxRationale === "object"
            ? String(cachedTxRationale.rationaleUrl || "").trim()
            : "";
        const cgovVote = lookupCgovSpoVoteRationale(cgovSpoLookup, vote);
        const cgovHasRationale = Boolean(cgovVote?.hasRationale);
        const cgovRationaleUrl = String(cgovVote?.rationaleUrl || "").trim();
        const resolvedHasRationale = resolveRationalePresence(vote, koiosVote, row.koiosVoteLookup);
        const spoEntry = {
          proposalId: row.proposalId,
          vote: titleCase(vote.vote),
          outcome: titleCase(outcome),
          voteTxHash: vote.tx_hash,
          votedAtUnix: spoVoteBlockTime || null,
          hasRationale: resolvedHasRationale || cachedHasRationale || cgovHasRationale,
          rationaleUrl: getVoteRationaleUrl(vote) || koiosVote?.rationaleUrl || cachedRationaleUrl || cgovRationaleUrl || "",
          voterRole: normalizeVoteRole(vote.voter_role)
        };
        if (!spoExisting || spoVoteBlockTime > spoExistingBlockTime) {
          spoEntry.voteHistory = [...(spoExisting?.voteHistory || (spoExisting ? [spoExisting] : []))];
          pool.votesByProposal.set(row.proposalId, spoEntry);
        } else {
          if (!spoExisting.voteHistory) spoExisting.voteHistory = [];
          spoExisting.voteHistory.push(spoEntry);
        }
      }
      syncState.processedProposals += 1;
    }
  }

  const neededTxHashes = new Set();
  for (const drep of drepAggregate.values()) {
    for (const vote of drep.votesByProposal.values()) {
      if (vote.voteTxHash && !voteTxTimeCache[vote.voteTxHash]) {
        neededTxHashes.add(vote.voteTxHash);
      }
    }
  }
  for (const pool of spoAggregate.values()) {
    for (const vote of pool.votesByProposal.values()) {
      if (vote.voteTxHash && !voteTxTimeCache[vote.voteTxHash]) {
        neededTxHashes.add(vote.voteTxHash);
      }
    }
  }
  for (const member of committeeAggregate.values()) {
    for (const vote of member.votesByProposal.values()) {
      if (vote.voteTxHash && !voteTxTimeCache[vote.voteTxHash]) {
        neededTxHashes.add(vote.voteTxHash);
      }
    }
  }
  const txHashesToFetch = Array.from(neededTxHashes).slice(0, VOTE_TX_TIME_MAX_LOOKUPS);
  for (let start = 0; start < txHashesToFetch.length; start += SYNC_BATCH_SIZE) {
    const batch = txHashesToFetch.slice(start, start + SYNC_BATCH_SIZE);
    await mapLimit(batch, SYNC_CONCURRENCY, async (txHash) => {
      try {
        const tx = await blockfrostGet(`/txs/${txHash}`);
        voteTxTimeCache[txHash] = Number(tx.block_time || 0);
      } catch (error) {
        voteTxTimeCache[txHash] = 0;
      }
    });
  }
  if (txHashesToFetch.length > 0) {
    saveVoteTxTimeCache();
  }

  const neededSpoRationaleTxHashes = new Set();
  for (const pool of spoAggregate.values()) {
    for (const vote of pool.votesByProposal.values()) {
      const txHash = String(vote.voteTxHash || "").trim().toLowerCase();
      if (!txHash) continue;
      if (vote.hasRationale === true) continue;
      if (String(vote.rationaleUrl || "").trim()) continue;
      if (voteTxRationaleCache[txHash] && voteTxRationaleCache[txHash].hasRationale) {
        vote.hasRationale = true;
        vote.rationaleUrl = String(voteTxRationaleCache[txHash].rationaleUrl || "").trim();
        continue;
      }
      neededSpoRationaleTxHashes.add(txHash);
    }
  }
  const spoRationaleHashes = Array.from(neededSpoRationaleTxHashes).slice(0, VOTE_TX_RATIONALE_MAX_LOOKUPS);
  const rationaleFetchStartedAt = Date.now();
  for (let start = 0; start < spoRationaleHashes.length; start += SYNC_BATCH_SIZE) {
    if (Date.now() - rationaleFetchStartedAt >= VOTE_TX_RATIONALE_MAX_DURATION_MS) break;
    const batch = spoRationaleHashes.slice(start, start + SYNC_BATCH_SIZE);
    await mapLimit(batch, SYNC_CONCURRENCY, async (txHash) => {
      await fetchTxRationaleFromBlockfrost(txHash).catch(() => null);
    });
  }
  if (spoRationaleHashes.length > 0) {
    for (const pool of spoAggregate.values()) {
      for (const vote of pool.votesByProposal.values()) {
        const txHash = String(vote.voteTxHash || "").trim().toLowerCase();
        if (!txHash) continue;
        const cached = voteTxRationaleCache[txHash];
        if (!cached || typeof cached !== "object") continue;
        if (!vote.hasRationale && cached.hasRationale) {
          vote.hasRationale = true;
        }
        if (!String(vote.rationaleUrl || "").trim() && String(cached.rationaleUrl || "").trim()) {
          vote.rationaleUrl = String(cached.rationaleUrl || "").trim();
        }
      }
    }
    saveVoteTxRationaleCache();
  }

  const drepIds = Array.from(drepAggregate.keys());
  const drepMetadataUrlNameCache = new Map();
  const drepMetadataPayloadCache = new Map();
  for (let start = 0; start < drepIds.length; start += SYNC_BATCH_SIZE) {
    const batch = drepIds.slice(start, start + SYNC_BATCH_SIZE);
    await mapLimit(batch, SYNC_CONCURRENCY, async (drepId) => {
      const safeId = encodeURIComponent(drepId);
      const nowMs = Date.now();
      const cached = drepMetaCache[drepId];
      const isFresh = cached && (nowMs - Number(cached.fetchedAt || 0)) < DREP_META_CACHE_TTL_MS;

      let detailsValue = isFresh ? cached.details : null;
      let metadataValue = isFresh ? cached.metadata : null;

      if (!isFresh) {
        const [details, metadata] = await Promise.allSettled([
          blockfrostGet(`/governance/dreps/${safeId}`),
          blockfrostGet(`/governance/dreps/${safeId}/metadata`)
        ]);
        detailsValue = details.status === "fulfilled" ? details.value : null;
        metadataValue = metadata.status === "fulfilled" ? metadata.value : null;
        drepMetaCache[drepId] = { fetchedAt: nowMs, details: detailsValue, metadata: metadataValue };
      }

      const row = drepAggregate.get(drepId);
      if (!row) return;
      if (detailsValue) {
        row.votingPowerAda = Math.floor(Number(detailsValue.amount || 0) / 1_000_000);
        const active = detailsValue?.active === true;
        const retired = detailsValue?.retired === true;
        const expired = detailsValue?.expired === true;
        row.active = active;
        row.retired = retired;
        row.expired = expired;
        row.activeEpoch = Number(detailsValue?.active_epoch || 0) || null;
        row.lastActiveEpoch = Number(detailsValue?.last_active_epoch || 0) || null;
        row.hasScript = detailsValue?.has_script === true;
        row.status = retired ? "retired" : expired ? "expired" : active ? "active" : "inactive";
      }
      if (metadataValue) {
        row.transparencyScore = computeTransparencyScore(metadataValue);
        row.profile = await resolveDrepProfileFromMetadataEnvelope(metadataValue, drepMetadataPayloadCache);
        row.name = resolveName(metadataValue.json_metadata, row.id);
        if (!row.name && row.profile?.name) {
          row.name = row.profile.name;
        }
        if (!row.name) {
          row.name = await resolveDrepNameFromMetadataEnvelope(
            metadataValue,
            drepMetadataUrlNameCache,
            drepMetadataPayloadCache
          );
        }
      }
    });
  }
  saveDrepMetaCache();

  const dreps = [];
  for (const row of drepAggregate.values()) {
    row.votes = Array.from(row.votesByProposal.values()).map((vote) => {
      const submittedAt = Number(proposalMetaById.get(vote.proposalId)?.blockTime || 0);
      const votedAt = Number(voteTxTimeCache[vote.voteTxHash] || 0);
      const responseHours =
        submittedAt > 0 && votedAt >= submittedAt
          ? (votedAt - submittedAt) / 3600
          : null;
      const resolvedVotedAt = votedAt || Number(vote.votedAtUnix || 0) || null;
      return {
        proposalId: vote.proposalId,
        vote: vote.vote,
        outcome: vote.outcome,
        voteTxHash: vote.voteTxHash || "",
        hasRationale: vote.hasRationale === null ? null : Boolean(vote.hasRationale),
        rationaleUrl: vote.rationaleUrl || "",
        voterRole: vote.voterRole || "drep",
        responseHours,
        votedAtUnix: resolvedVotedAt,
        votedAt: resolvedVotedAt ? new Date(resolvedVotedAt * 1000).toISOString() : null,
        voteHistory: Array.isArray(vote.voteHistory) && vote.voteHistory.length > 0
          ? vote.voteHistory.map(h => ({
              vote: h.vote,
              voteTxHash: h.voteTxHash || "",
              votedAtUnix: Number(voteTxTimeCache[h.voteTxHash] || h.votedAtUnix || 0) || null,
            }))
          : undefined
      };
    });
    delete row.votesByProposal;
    const comparable = row.votes.filter((vote) => {
      const o = String(vote.outcome).toLowerCase();
      return o === "yes" || o === "no";
    });
    if (comparable.length > 0) {
      const hits = comparable.filter((vote) => String(vote.vote).toLowerCase() === String(vote.outcome).toLowerCase()).length;
      row.consistency = (hits / comparable.length) * 100;
    }
    if (Number.isFinite(row.firstVoteBlockTime)) {
      let eligible = 0;
      for (const meta of proposalMetaById.values()) {
        if (!meta.hasCommitteeVotes) continue;
        if ((meta.blockTime || 0) >= row.firstVoteBlockTime) eligible += 1;
      }
      row.totalEligibleVotes = Math.max(eligible, row.votes.length, 1);
    } else {
      row.totalEligibleVotes = Math.max(row.votes.length, 1);
    }
    dreps.push(row);
  }

  for (const [drepId, powerAdaRaw] of currentDrepPowerMap.entries()) {
    const exists = drepAggregate.get(drepId);
    if (exists) continue;
    const powerAda = Number(powerAdaRaw || 0);
    dreps.push({
      id: drepId,
      name: "",
      status: "unknown",
      active: null,
      retired: null,
      expired: null,
      activeEpoch: null,
      lastActiveEpoch: null,
      hasScript: null,
      transparencyScore: 20,
      consistency: 0,
      totalEligibleVotes: Math.max(proposals.length, 1),
      firstVoteBlockTime: Number.MAX_SAFE_INTEGER,
      votingPowerAda: Number.isFinite(powerAda) ? Math.max(0, powerAda) : 0,
      profile: {
        name: "",
        bio: "",
        motivations: "",
        objectives: "",
        qualifications: "",
        email: "",
        imageUrl: "",
        references: []
      },
      votes: []
    });
  }

  for (const drepId of allDrepIds) {
    if (!drepId || drepAggregate.has(drepId)) continue;
    const powerAda = Number(currentDrepPowerMap.get(drepId) || 0);
    dreps.push({
      id: drepId,
      name: "",
      status: "unknown",
      active: null,
      retired: null,
      expired: null,
      activeEpoch: null,
      lastActiveEpoch: null,
      hasScript: null,
      transparencyScore: 20,
      consistency: 0,
      totalEligibleVotes: Math.max(proposals.length, 1),
      firstVoteBlockTime: Number.MAX_SAFE_INTEGER,
      votingPowerAda: Number.isFinite(powerAda) ? Math.max(0, powerAda) : 0,
      profile: {
        name: "",
        bio: "",
        motivations: "",
        objectives: "",
        qualifications: "",
        email: "",
        imageUrl: "",
        references: []
      },
      votes: []
    });
  }

  if (currentDrepPowerMap.size > 0) {
    for (const row of dreps) {
      if (currentDrepPowerMap.has(row.id)) {
        row.votingPowerAda = Number(currentDrepPowerMap.get(row.id) || 0);
      }
    }
  }

  dreps.sort((a, b) => b.votingPowerAda - a.votingPowerAda);

  const committeeMembers = [];
  const committeeRosterByHotHex = new Map();
  if (koiosCommitteeInfo && Array.isArray(koiosCommitteeInfo.members)) {
    for (const member of koiosCommitteeInfo.members) {
      const hotHex = String(member?.cc_hot_hex || "").toLowerCase();
      if (hotHex) committeeRosterByHotHex.set(hotHex, member);
    }
  }
  const seatStartByColdHash = new Map();
  const latestEnactedCommitteeByCredential = new Map();
  const latestEnactedCredentialByName = new Map();
  for (const info of Object.values(proposalInfoById)) {
    const gType = String(info?.governanceType || "").toLowerCase();
    if (!gType.includes("new committee")) continue;
    const enacted = Number(info?.enactedEpoch);
    if (!Number.isFinite(enacted) || enacted <= 0) continue;
    const hashes = collectHexHashes(info?.governanceDescription || {});
    for (const h of hashes) {
      const current = seatStartByColdHash.get(h);
      if (!Number.isFinite(current) || enacted > current) {
        seatStartByColdHash.set(h, enacted);
      }
    }
  }
  const enactedCommitteeProposals = Object.entries(proposalInfoById)
    .map(([proposalId, info]) => ({ proposalId, info }))
    .filter(({ info }) => {
      const gType = String(info?.governanceType || "").toLowerCase();
      const enacted = Number(info?.enactedEpoch || 0);
      return gType.includes("new committee") && Number.isFinite(enacted) && enacted > 0;
    })
    .sort((a, b) => Number(b.info?.enactedEpoch || 0) - Number(a.info?.enactedEpoch || 0));

  // Auto-detect retirement points from enacted committee transitions:
  // if a credential appears in one enacted roster and is absent in the next,
  // treat the end of the previous epoch as the effective retirement epoch.
  const committeeRetirementEpochByCredential = new Map();
  const enactedCommitteeTimeline = [];
  for (const { proposalId, info } of [...enactedCommitteeProposals].sort(
    (a, b) => Number(a.info?.enactedEpoch || 0) - Number(b.info?.enactedEpoch || 0)
  )) {
    const enactedEpoch = Number(info?.enactedEpoch || 0);
    if (!Number.isFinite(enactedEpoch) || enactedEpoch <= 0) continue;
    const meta = proposalMetadataById.get(proposalId);
    const parsedMap = parseCommitteeMetadataNameMap(meta);
    const credentials = new Set(
      Array.from(parsedMap.keys())
        .map((k) => String(k || "").trim().toLowerCase())
        .filter((k) => k.startsWith("cc_hot1") || k.startsWith("cc_cold1"))
    );
    if (credentials.size === 0) continue;
    enactedCommitteeTimeline.push({ enactedEpoch, credentials });
  }
  for (let i = 0; i < enactedCommitteeTimeline.length - 1; i += 1) {
    const current = enactedCommitteeTimeline[i];
    const next = enactedCommitteeTimeline[i + 1];
    const retirementEpoch = Number(next.enactedEpoch) - 1;
    if (!Number.isFinite(retirementEpoch) || retirementEpoch <= 0) continue;
    for (const credential of current.credentials) {
      if (next.credentials.has(credential)) continue;
      const existing = Number(committeeRetirementEpochByCredential.get(credential) || 0);
      if (!Number.isFinite(existing) || existing <= 0 || retirementEpoch > existing) {
        committeeRetirementEpochByCredential.set(credential, retirementEpoch);
      }
    }
  }

  for (const { proposalId } of enactedCommitteeProposals) {
    const meta = proposalMetadataById.get(proposalId);
    const parsedMap = parseCommitteeMetadataNameMap(meta);
    for (const [k, v] of parsedMap.entries()) {
      if (!latestEnactedCommitteeByCredential.has(k)) {
        latestEnactedCommitteeByCredential.set(k, v);
      }
      const key = String(v || "").toLowerCase();
      if (!latestEnactedCredentialByName.has(key)) {
        latestEnactedCredentialByName.set(key, { cold: "", hot: "" });
      }
      const entry = latestEnactedCredentialByName.get(key);
      if (k.startsWith("cc_cold1") && !entry.cold) entry.cold = k;
      if (k.startsWith("cc_hot1") && !entry.hot) entry.hot = k;
    }
  }
  const CONWAY_GENESIS_EPOCH = 507;
  const ccNameCache = new Map();

  for (const row of committeeAggregate.values()) {
    row.votes = Array.from(row.votesByProposal.values()).map((vote) => {
      const submittedAt = Number(proposalMetaById.get(vote.proposalId)?.blockTime || 0);
      const votedAt = Number(voteTxTimeCache[vote.voteTxHash] || 0);
      const responseHours =
        submittedAt > 0 && votedAt >= submittedAt
          ? (votedAt - submittedAt) / 3600
          : null;
      return {
        proposalId: vote.proposalId,
        vote: vote.vote,
        outcome: vote.outcome,
        voteTxHash: vote.voteTxHash || "",
        hasRationale: vote.hasRationale === null ? null : Boolean(vote.hasRationale),
        rationaleUrl: vote.rationaleUrl || "",
        rationaleBodyLength: Number(vote.rationaleBodyLength || 0),
        rationaleSectionCount: Number(vote.rationaleSectionCount || 0),
        voterRole: vote.voterRole || "constitutional_committee",
        responseHours,
        votedAtUnix: votedAt || Number(vote.votedAtUnix || 0) || null,
        votedAt: votedAt ? new Date(votedAt * 1000).toISOString() : null,
        voteHistory: Array.isArray(vote.voteHistory) && vote.voteHistory.length > 0
          ? vote.voteHistory.map(h => ({
              vote: h.vote,
              voteTxHash: h.voteTxHash || "",
              votedAtUnix: Number(voteTxTimeCache[h.voteTxHash] || h.votedAtUnix || 0) || null,
            }))
          : undefined
      };
    });
    delete row.votesByProposal;
    const comparable = row.votes.filter((vote) => {
      const o = String(vote.outcome).toLowerCase();
      return o === "yes" || o === "no";
    });
    if (comparable.length > 0) {
      const hits = comparable.filter((vote) => String(vote.vote).toLowerCase() === String(vote.outcome).toLowerCase()).length;
      row.consistency = (hits / comparable.length) * 100;
    }
    if (Number.isFinite(row.firstVoteBlockTime)) {
      let eligible = 0;
      for (const meta of proposalMetaById.values()) {
        if (!meta.hasDrepVotes) continue;
        if ((meta.blockTime || 0) >= row.firstVoteBlockTime) eligible += 1;
      }
      row.totalEligibleVotes = Math.max(eligible, row.votes.length, 1);
    } else {
      row.totalEligibleVotes = Math.max(row.votes.length, 1);
    }

    // Try the roster lookup with the raw ID first, then fall back to the hex
    // conversion of a bech32 ID — Blockfrost returns cc_hot1… bech32 but the
    // Koios roster map is keyed by the underlying hex.
    const rowIdRaw = String(row.id || "").toLowerCase();
    const rowIdHexFromBech32 = bech32IdToHex(String(row.id || "")).toLowerCase();
    const rosterMember =
      committeeRosterByHotHex.get(rowIdRaw) ||
      (rowIdHexFromBech32 ? committeeRosterByHotHex.get(rowIdHexFromBech32) : null) ||
      null;
    row.hotCredential = rosterMember?.cc_hot_id || null;
    row.coldCredential = rosterMember?.cc_cold_id || null;
    // If row.id is itself a bech32 hot credential use it directly — this is
    // the common case when Blockfrost returns the voter as cc_hot1… and the
    // Koios roster lookup above still came up empty (e.g. key rotation).
    if (!row.hotCredential && rowIdRaw.startsWith("cc_hot")) {
      row.hotCredential = String(row.id).trim();
    }
    if (!row.hotCredential && typeof row.koiosVoterId === "string" && row.koiosVoterId.startsWith("cc_hot1")) {
      row.hotCredential = row.koiosVoterId;
    }
    if (!row.coldCredential && typeof row.koiosVoterId === "string" && row.koiosVoterId.startsWith("cc_cold1")) {
      row.coldCredential = row.koiosVoterId;
    }
    if (!row.coldCredential && row.hotCredential && CC_COLD_OVERRIDES_BY_HOT[row.hotCredential]) {
      row.coldCredential = CC_COLD_OVERRIDES_BY_HOT[row.hotCredential];
    }
    const coldHex =
      String(rosterMember?.cc_cold_hex || "").toLowerCase() ||
      bech32IdToHex(String(rosterMember?.cc_cold_id || "")).toLowerCase();
    row.hotHex = String(rosterMember?.cc_hot_hex || "").toLowerCase() || null;
    row.coldHex = coldHex || null;
    row.expirationEpoch = Number.isFinite(Number(rosterMember?.expiration_epoch)) ? Number(rosterMember.expiration_epoch) : null;
    const isAuthorized = String(rosterMember?.status || "").toLowerCase() === "authorized";
    const hasRoster = Boolean(rosterMember);
    const isActive = isAuthorized && row.expirationEpoch !== null && latestEpoch > 0 ? row.expirationEpoch > latestEpoch : false;

    if (hasRoster) {
      row.status = isActive ? "active" : "expired";
    } else {
      const hasRecentVote = row.votes.some((vote) => {
        const submittedEpoch = Number(proposalInfoById?.[vote.proposalId]?.submittedEpoch || 0);
        return latestEpoch > 0 && Number.isFinite(submittedEpoch) && submittedEpoch >= Math.max(0, latestEpoch - 12);
      });
      row.status = hasRecentVote ? "active" : "expired";
    }
    row.seatStartEpoch = coldHex ? seatStartByColdHash.get(coldHex) || null : null;

    committeeMembers.push(row);
  }

  const ccRowsNeedingName = committeeMembers.filter((row) => !row.name && row.hotCredential);
  await mapLimit(ccRowsNeedingName, Math.max(1, Math.min(3, SYNC_CONCURRENCY)), async (row) => {
    if (!row.hotCredential) return;
    if (!ccNameCache.has(row.hotCredential)) {
      const resolved = await resolveCommitteeMemberNameFromKoiosVoteMeta(row.hotCredential);
      ccNameCache.set(row.hotCredential, resolved || "");
    }
    row.name = ccNameCache.get(row.hotCredential) || row.name || "";
  });

  for (const row of committeeMembers) {
    if (!row.hotCredential) {
      const rowIdHex = String(row.id || "").trim().toLowerCase();
      const rowHotHex = String(row.hotHex || "").trim().toLowerCase();
      const mappedHot = CC_HOT_HEX_TO_HOT_CREDENTIAL[rowIdHex] || CC_HOT_HEX_TO_HOT_CREDENTIAL[rowHotHex] || "";
      if (mappedHot) row.hotCredential = mappedHot;
    }
    const aliases = [
      row.hotCredential,
      row.coldCredential,
      row.hotHex,
      row.coldHex,
      row.id,
      row.id ? `keyHash-${row.id}` : "",
      row.id ? `scriptHash-${row.id}` : ""
    ]
      .filter(Boolean)
      .map((x) => String(x).toLowerCase());
    if (!row.name) {
      for (const a of aliases) {
        const mapped = latestEnactedCommitteeByCredential.get(a);
        if (mapped) {
          row.name = mapped;
          break;
        }
      }
    }
    if (!row.coldCredential) {
      for (const a of aliases) {
        if (a.startsWith("cc_cold1")) {
          row.coldCredential = a;
          break;
        }
      }
    }
    if (!row.hotCredential) {
      for (const a of aliases) {
        if (a.startsWith("cc_hot1")) {
          row.hotCredential = a;
          break;
        }
      }
    }
    if (!row.coldCredential && row.hotCredential && CC_COLD_OVERRIDES_BY_HOT[row.hotCredential]) {
      row.coldCredential = CC_COLD_OVERRIDES_BY_HOT[row.hotCredential];
    }
    if (row.name) {
      const byName = latestEnactedCredentialByName.get(String(row.name).toLowerCase());
      if (byName) {
        if (!row.coldCredential && byName.cold) row.coldCredential = byName.cold;
        if (!row.hotCredential && byName.hot) row.hotCredential = byName.hot;
      }
    }
    if (!row.name && row.hotCredential && CC_NAME_OVERRIDES_BY_HOT[row.hotCredential]) {
      row.name = CC_NAME_OVERRIDES_BY_HOT[row.hotCredential];
    }
    // Canonicalize known CC labels by hot credential, even if a source already provided a name.
    if (row.hotCredential && CC_NAME_OVERRIDES_BY_HOT[row.hotCredential]) {
      row.name = CC_NAME_OVERRIDES_BY_HOT[row.hotCredential];
    }
    const hotKey = String(row.hotCredential || "").toLowerCase();
    const nameKey = String(row.name || "").trim().toLowerCase();
    const epochOverride = CC_EPOCH_OVERRIDES_BY_HOT[hotKey] || CC_EPOCH_OVERRIDES_BY_NAME[nameKey] || null;
    if (epochOverride) {
      if (Number.isFinite(Number(epochOverride.seatStartEpoch))) {
        row.seatStartEpoch = Number(epochOverride.seatStartEpoch);
      }
      if (Number.isFinite(Number(epochOverride.expirationEpoch))) {
        row.expirationEpoch = Number(epochOverride.expirationEpoch);
      }
      if (typeof epochOverride.status === "string" && epochOverride.status.trim()) {
        row.status = String(epochOverride.status).trim().toLowerCase();
      } else if (row.expirationEpoch !== null && latestEpoch > 0) {
        row.status = row.expirationEpoch > latestEpoch ? "active" : "expired";
      }
    }
    const name = String(row.name || "").trim();
    const isEasternCardanoCouncil = /eastern\s+cardano\s+council/i.test(name);
    const isLegacyCardanoJapan = /^cardano\s+japan$/i.test(name);
    if (isEasternCardanoCouncil || isLegacyCardanoJapan) {
      row.seatStartEpoch = CONWAY_GENESIS_EPOCH;
    }
    const isCardanoAtlanticCouncil = /cardano\s+atlantic\s+council/i.test(String(row.name || ""));
    if (isCardanoAtlanticCouncil) row.status = "retired";

    const retirementEpochCandidates = [
      String(row.hotCredential || "").toLowerCase(),
      String(row.coldCredential || "").toLowerCase()
    ]
      .map((credential) => Number(committeeRetirementEpochByCredential.get(credential) || 0))
      .filter((epoch) => Number.isFinite(epoch) && epoch > 0);
    if (retirementEpochCandidates.length > 0) {
      const autoRetirementEpoch = Math.min(...retirementEpochCandidates);
      row.expirationEpoch = Number.isFinite(Number(row.expirationEpoch))
        ? Math.min(Number(row.expirationEpoch), autoRetirementEpoch)
        : autoRetirementEpoch;
      if (latestEpoch > 0 && autoRetirementEpoch < latestEpoch) {
        row.status = "retired";
      }
    }
  }

  // Preserve known identity/seat metadata for legacy members when live enrichment is incomplete.
  const latestHistorySnapshot = readLatestSnapshotFromHistory();
  const historyCommitteeRows = Array.isArray(latestHistorySnapshot?.committeeMembers)
    ? latestHistorySnapshot.committeeMembers
    : [];
  const historyByAlias = new Map();
  for (const hr of historyCommitteeRows) {
    const aliases = [
      hr?.id,
      hr?.hotCredential,
      hr?.coldCredential,
      hr?.hotHex,
      hr?.coldHex
    ]
      .map((x) => String(x || "").trim().toLowerCase())
      .filter(Boolean);
    for (const alias of aliases) {
      if (!historyByAlias.has(alias)) historyByAlias.set(alias, hr);
    }
  }
  for (const row of committeeMembers) {
    const aliases = [
      row?.id,
      row?.hotCredential,
      row?.coldCredential,
      row?.hotHex,
      row?.coldHex
    ]
      .map((x) => String(x || "").trim().toLowerCase())
      .filter(Boolean);
    let match = null;
    for (const alias of aliases) {
      if (historyByAlias.has(alias)) {
        match = historyByAlias.get(alias);
        break;
      }
    }
    if (!match) continue;
    if (!row.name && match.name) row.name = match.name;
    if (!row.hotCredential && match.hotCredential) row.hotCredential = match.hotCredential;
    if (!row.coldCredential && match.coldCredential) row.coldCredential = match.coldCredential;
    if (!row.seatStartEpoch && Number.isFinite(Number(match.seatStartEpoch))) {
      row.seatStartEpoch = Number(match.seatStartEpoch);
    }
    if (!row.expirationEpoch && Number.isFinite(Number(match.expirationEpoch))) {
      row.expirationEpoch = Number(match.expirationEpoch);
    }
  }
  committeeMembers.sort((a, b) => b.votes.length - a.votes.length);

  const spos = [];
  for (const row of spoAggregate.values()) {
    row.votes = Array.from(row.votesByProposal.values()).map((vote) => {
      const submittedAt = Number(proposalMetaById.get(vote.proposalId)?.blockTime || 0);
      const votedAt = Number(voteTxTimeCache[vote.voteTxHash] || 0);
      const responseHours =
        submittedAt > 0 && votedAt >= submittedAt
          ? (votedAt - submittedAt) / 3600
          : null;
      return {
        proposalId: vote.proposalId,
        vote: vote.vote,
        outcome: vote.outcome,
        voteTxHash: vote.voteTxHash || "",
        hasRationale: vote.hasRationale === null ? null : Boolean(vote.hasRationale),
        rationaleUrl: vote.rationaleUrl || "",
        voterRole: vote.voterRole || "stake_pool",
        responseHours,
        votedAtUnix: votedAt || Number(vote.votedAtUnix || 0) || null,
        votedAt: votedAt ? new Date(votedAt * 1000).toISOString() : null,
        voteHistory: Array.isArray(vote.voteHistory) && vote.voteHistory.length > 0
          ? vote.voteHistory.map(h => ({
              vote: h.vote,
              voteTxHash: h.voteTxHash || "",
              votedAtUnix: Number(voteTxTimeCache[h.voteTxHash] || h.votedAtUnix || 0) || null,
            }))
          : undefined
      };
    });
    delete row.votesByProposal;
    const comparable = row.votes.filter((vote) => {
      const o = String(vote.outcome).toLowerCase();
      return o === "yes" || o === "no";
    });
    if (comparable.length > 0) {
      const hits = comparable.filter((vote) => String(vote.vote).toLowerCase() === String(vote.outcome).toLowerCase()).length;
      row.consistency = (hits / comparable.length) * 100;
    }
    if (Number.isFinite(row.firstVoteBlockTime)) {
      let eligible = 0;
      for (const meta of proposalMetaById.values()) {
        if (!meta.hasSpoVotes) continue;
        if ((meta.blockTime || 0) >= row.firstVoteBlockTime) eligible += 1;
      }
      row.totalEligibleVotes = Math.max(eligible, row.votes.length, 1);
    } else {
      row.totalEligibleVotes = Math.max(row.votes.length, 1);
    }
    spos.push(row);
  }
  const spoRoster = await fetchSpoGovernanceFallbackRows(SPO_FALLBACK_LIMIT).catch(() => []);
  const spoRosterById = new Map(
    (Array.isArray(spoRoster) ? spoRoster : [])
      .map((row) => [String(row?.id || "").trim(), row])
      .filter(([id]) => Boolean(id))
  );
  for (const row of spos) {
    const profile = spoRosterById.get(String(row.id || "").trim());
    if (!profile) continue;
    if (!row.name && profile.name) row.name = String(profile.name || "").trim();
    if (!row.homepage && profile.homepage) row.homepage = String(profile.homepage || "").trim();
    if (!row.delegatedDrepLiteralRaw && profile.delegatedDrepLiteralRaw) {
      row.delegatedDrepLiteralRaw = String(profile.delegatedDrepLiteralRaw || "").trim();
      row.delegatedDrepLiteral = String(profile.delegatedDrepLiteral || "").trim();
      row.delegationStatus = String(profile.delegationStatus || "").trim() || row.delegationStatus || "Unknown";
    }
    if ((row.votingPowerAda === null || row.votingPowerAda === undefined || row.votingPowerAda <= 0) && Number.isFinite(Number(profile?.votingPowerAda))) {
      row.votingPowerAda = Math.max(0, Number(profile.votingPowerAda));
    }
  }
  if (Array.isArray(spoRoster) && spoRoster.length > 0) {
    const seen = new Set(spos.map((row) => String(row.id || "").trim()));
    for (const pool of spoRoster) {
      const poolId = String(pool?.id || "").trim();
      if (!poolId || seen.has(poolId)) continue;
      seen.add(poolId);
      spos.push({
        id: poolId,
        name: String(pool?.name || "").trim(),
        homepage: String(pool?.homepage || "").trim(),
        status: String(pool?.status || "").trim().toLowerCase() || "registered",
        delegatedDrepLiteralRaw: String(pool?.delegatedDrepLiteralRaw || "").trim(),
        delegatedDrepLiteral: String(pool?.delegatedDrepLiteral || "").trim(),
        delegationStatus: String(pool?.delegationStatus || "").trim() || "Unknown",
        transparencyScore: null,
        consistency: 0,
        totalEligibleVotes: 0,
        firstVoteBlockTime: Number.MAX_SAFE_INTEGER,
        votingPowerAda: Number.isFinite(Number(pool?.votingPowerAda)) ? Math.max(0, Number(pool.votingPowerAda)) : 0,
        votes: []
      });
    }
  }
  // Persist delegation labels into snapshots so cold starts do not need an
  // API-time warm-up to recover Always Abstain / No Confidence buckets.
  mergeSpoDelegationFromProfile(spos);
  await warmSpoDelegationFromKoios(spos).catch(() => null);
  mergeSpoDelegationFromProfile(spos);
  spos.sort((a, b) => {
    const voteDelta = Number((b?.votes || []).length) - Number((a?.votes || []).length);
    if (voteDelta !== 0) return voteDelta;
    return Number(b.votingPowerAda || 0) - Number(a.votingPowerAda || 0);
  });

  const specialDreps = await fetchSpecialDreps(true);
  await enrichCommitteeVotesWithQualitySignals(committeeMembers);

  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    latestEpoch,
    drepParticipationStartEpoch: DREP_PARTICIPATION_START_EPOCH,
    proposalCount: proposalsAll.length,
    scannedProposalCount: proposals.length,
    processedProposalCount: syncState.processedProposals,
    skippedProposalCount,
    voteFetchErrorCount,
    partial: skippedProposalCount > 0 || voteFetchErrorCount > 0 || proposals.length < proposalsAll.length,
    notice: proposals.length < proposalsAll.length
      ? "Snapshot built from scanned proposal window. Increase PROPOSAL_SCAN_LIMIT for fuller history."
      : "",
    thresholdContext,
    proposalInfo: proposalInfoById,
    specialDreps,
    dreps: DREP_LIMIT > 0 ? dreps.slice(0, DREP_LIMIT) : dreps,
    committeeMembers,
    spos
  };
}

/** Compute submittedEpoch from submittedAtUnix for any proposal that is missing it. */
function patchMissingProposalEpochs(snapshotObj) {
  const proposals = snapshotObj?.proposalInfo;
  if (!proposals || typeof proposals !== "object") return;
  const SHELLEY_START = 1596059091;
  const EPOCH_SECS = 432000;
  for (const p of Object.values(proposals)) {
    if (!p || p.submittedEpoch) continue;
    const unix = Number(p.submittedAtUnix || 0);
    if (unix > 0) {
      p.submittedEpoch = 208 + Math.floor((unix - SHELLEY_START) / EPOCH_SECS);
    }
  }
}

/** Re-fetch IPFS metadata for proposals that have a URL but no metadataJson. Runs in background. */
async function backfillMissingProposalMetadata(snapshotObj) {
  const proposals = snapshotObj?.proposalInfo;
  if (!proposals || typeof proposals !== "object") return;
  const missing = Object.values(proposals).filter(
    (p) => p && !p.metadataJson && p.metadataUrl && typeof p.metadataUrl === "string"
  );
  if (missing.length === 0) return;
  const cache = new Map();
  for (const p of missing) {
    try {
      const raw = await fetchRawMetadataByUrl(p.metadataUrl, cache).catch(() => null);
      if (!raw || typeof raw !== "object") continue;
      p.metadataJson = raw;
      const resolved = resolveNameFromRawMetadata(raw);
      if (resolved) {
        const body = raw.body && typeof raw.body === "object" ? raw.body : raw;
        p.actionName = resolved;
        if (!p.rationale && body.rationale) p.rationale = String(body.rationale).slice(0, 4000);
      }
    } catch {
      // best-effort
    }
  }
}

function publishSnapshot(payload) {
  if (!payload || typeof payload !== "object") return;
  snapshot = withSnapshotNetwork(payload);
  // Always recompute thresholds so code changes take effect without a
  // manual snapshot wipe.
  refreshAllThresholdInfo(snapshot);
  patchMissingProposalEpochs(snapshot);
  backfillMissingProposalMetadata(snapshot).catch(() => null);
  if (PERSIST_RUNTIME_SNAPSHOT_ON_PUBLISH) {
    saveSnapshotToDisk(snapshot);
    saveSeedSnapshotToDisk(snapshot);
  }
  if (DREP_RATIONALE_WARM_ON_PUBLISH) {
    warmDrepRationaleCacheFromSnapshot(snapshot).catch(() => null);
  }
  backfillEpochSnapshotsFromCurrent(false);
  // Notify SSE clients that a fresh snapshot is available.
  if (sseClients.size > 0) {
    const ssePayload = `event: snapshot-updated\ndata: ${JSON.stringify({ updatedAt: new Date().toISOString(), mode: syncState.lastSyncMode || "delta" })}\n\n`;
    for (const client of sseClients) {
      try { client.write(ssePayload); }
      catch { sseClients.delete(client); }
    }
  }
}

function promotePendingSnapshot() {
  if (!pendingSnapshot) return;
  const candidate = pickBestSnapshotForApi(pendingSnapshot);
  if (!snapshotIsComplete(candidate)) return;
  publishSnapshot(candidate);
  pendingSnapshot = null;
  pendingSnapshotBuiltAt = null;
}

function scheduleDailyUtcHours(hours, label, callback) {
  if (!Array.isArray(hours) || hours.length === 0) return;
  const scheduleNext = () => {
    const now = new Date();
    const nowMs = now.getTime();
    let next = null;
    for (const hour of hours) {
      const candidate = new Date(now);
      candidate.setUTCHours(hour, 0, 0, 0);
      if (candidate.getTime() <= nowMs) {
        candidate.setUTCDate(candidate.getUTCDate() + 1);
      }
      if (!next || candidate.getTime() < next.getTime()) {
        next = candidate;
      }
    }
    const waitMs = Math.max(1000, next.getTime() - nowMs);
    setTimeout(async () => {
      try {
        await callback();
      } catch (error) {
        syncState.lastError = `${label} scheduler error: ${error.message || error}`;
      } finally {
        scheduleNext();
      }
    }, waitMs);
  };
  scheduleNext();
}

async function runSync(options = {}) {
  if (syncState.syncing) return;
  if (!BLOCKFROST_API_KEY) {
    syncState.lastError = "Missing BLOCKFROST_API_KEY environment variable.";
    return;
  }

  syncState.syncing = true;
  syncState.lastStartedAt = new Date().toISOString();
  syncState.lastError = null;

  try {
    const base = snapshot;
    const baseEpoch = Number(base?.latestEpoch || 0);
    const lastEpoch = Number(syncState.lastEpochAtSync || 0);

    // Use incremental delta when:
    //   - We have a complete existing snapshot to build on, AND
    //   - The epoch has not advanced since the last sync (no boundary crossing)
    //   - Not explicitly forced to do a full rebuild
    const canDelta =
      !options.forceFull &&
      snapshotIsComplete(base) &&
      baseEpoch > 0 &&
      (lastEpoch === 0 || baseEpoch === lastEpoch);

    let fresh;
    if (canDelta) {
      syncState.lastSyncMode = "delta";
      fresh = await buildDeltaSnapshot(base);
    } else {
      syncState.lastSyncMode = "full";
      fresh = await buildFullSnapshot();
    }

    const candidate = fresh;
    const currentServed = snapshot;
    const canPromoteNow = snapshotIsComplete(candidate) || !snapshotIsComplete(currentServed);

    // Always publish immediately (user preference: option 3).
    if (canPromoteNow) {
      publishSnapshot(candidate);
    } else {
      pendingSnapshot = candidate;
      pendingSnapshotBuiltAt = new Date().toISOString();
    }

    syncState.lastCompletedAt = new Date().toISOString();
    syncState.lastEpochAtSync = Number(candidate?.latestEpoch || fresh?.latestEpoch || baseEpoch || 0);
  } catch (error) {
    syncState.lastError = error.message;
  } finally {
    syncState.syncing = false;
  }
}

function startScheduler() {
  // How often to force a full rebuild (epoch boundary check).
  // The full rebuild also runs automatically whenever the epoch advances.
  // This is a safety-net interval (default: once per day) in case the epoch
  // check inside runSync misses a boundary due to API errors.
  const FULL_REBUILD_INTERVAL_MS = Number(process.env.FULL_REBUILD_INTERVAL_MS || 24 * 60 * 60 * 1000);

  // How many times to retry the startup full sync if it produces incomplete data.
  const STARTUP_MAX_RETRIES = Number(process.env.STARTUP_MAX_RETRIES || 3);

  // How long to wait between startup retry attempts (default: 30 seconds).
  const STARTUP_RETRY_DELAY_MS = Number(process.env.STARTUP_RETRY_DELAY_MS || 30 * 1000);

  // Wait for the current sync to finish before checking results.
  async function waitForSync() {
    while (syncState.syncing) {
      await sleep(1000);
    }
  }

  // Run the initial sync with retries, then start ongoing polling.
  // If a complete seed/snapshot is already loaded we run a delta so startup
  // is near-instant; otherwise we force a full rebuild to populate everything.
  // Delta polling is deferred until the first sync completes so deltas always
  // have a complete base to build on.
  async function runStartupSync() {
    for (let attempt = 1; attempt <= STARTUP_MAX_RETRIES; attempt++) {
      const base = pickBestSnapshotForApi(snapshot);
      runSync({ forceFull: !snapshotIsComplete(base) });
      await waitForSync();

      const served = pickBestSnapshotForApi(snapshot);
      if (snapshotIsComplete(served)) break;

      if (attempt < STARTUP_MAX_RETRIES) {
        await sleep(STARTUP_RETRY_DELAY_MS);
      }
    }

    // Start regular polling only after the initial full sync has settled.
    setInterval(() => runSync(), DELTA_POLL_MS);

    // Daily safety-net full rebuild (catches any drift / epoch rollover that
    // the epoch-change detection inside runSync might have missed).
    setInterval(() => runSync({ forceFull: true }), FULL_REBUILD_INTERVAL_MS);
  }

  setTimeout(runStartupSync, SYNC_STARTUP_DELAY_MS);
}

/**
 * Build page-specific SEO metadata from the in-memory snapshot.
 * Returns { title, description, canonicalPath, jsonLd }.
 */
function resolveSeoForPath(pathname) {
  const base = CANONICAL_URL || "";
  const canonicalPath = pathname.split("?")[0];
  const canonicalHref = `${base}${canonicalPath}`;

  // ── Proposal detail: /actions/:proposalId ─────────────────────────────────
  const proposalMatch = canonicalPath.match(/^\/actions\/(.+)$/);
  if (proposalMatch) {
    const pid = decodeURIComponent(proposalMatch[1]);
    const info = snapshot.proposalInfo?.[pid] || null;
    const name = info?.actionName || null;
    const gtype = info?.governanceType || "Governance Proposal";
    const title = name ? `${name} — ${gtype} | Civitas` : `${gtype} | Civitas`;
    const description = name
      ? `Vote breakdown, DRep rationales, and outcome for "${name}" — a Cardano ${gtype} proposal.`
      : `Detailed voting breakdown, DRep and SPO rationales, and outcome for a Cardano governance proposal.`;
    const jsonLd = JSON.stringify({
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Governance Actions", item: `${base}/actions` },
            { "@type": "ListItem", position: 2, name: name || pid, item: canonicalHref }
          ]
        },
        name ? {
          "@type": "CreativeWork",
          name,
          description: `Cardano ${gtype} governance proposal`,
          url: canonicalHref,
          about: { "@type": "Thing", name: "Cardano Blockchain Governance" }
        } : null
      ].filter(Boolean)
    });
    return { title, description, canonicalHref, jsonLd };
  }

  // ── DRep profile: /dreps/:actorId ─────────────────────────────────────────
  const drepMatch = canonicalPath.match(/^\/dreps\/(.+)$/);
  if (drepMatch) {
    const aid = decodeURIComponent(drepMatch[1]);
    const drep = (snapshot.dreps || []).find((d) => d.id === aid) || null;
    const name = drep?.name || null;
    const display = name || `${aid.slice(0, 14)}…`;
    const title = `${display} — DRep Profile | Civitas`;
    const description = `Voting history, accountability score, and rationale coverage for Cardano DRep ${display}.`;
    const jsonLd = JSON.stringify({
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "DRep Dashboard", item: `${base}/dreps` },
            { "@type": "ListItem", position: 2, name: display, item: canonicalHref }
          ]
        },
        {
          "@type": "Person",
          name: display,
          identifier: aid,
          url: canonicalHref,
          description: "Cardano Delegated Representative (DRep)"
        }
      ]
    });
    return { title, description, canonicalHref, jsonLd };
  }

  // ── DRep delegate link: /delegate/:drepId ───────────────────────
  const delegateMatch = canonicalPath.match(/^\/delegate\/(.+)$/);
  if (delegateMatch) {
    const aid = decodeURIComponent(delegateMatch[1]);
    const drep = (snapshot.dreps || []).find((d) => d.id === aid) || null;
    const name = drep?.name || null;
    const display = name || `${aid.slice(0, 14)}…`;
    const title = `Delegate to ${display} | Civitas`;
    const description = `One-click delegate your Cardano governance voting power to ${display} via Civitas.`;
    const jsonLd = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "DRep Dashboard", item: `${base}/dreps` },
        { "@type": "ListItem", position: 2, name: `Delegate to ${display}`, item: canonicalHref }
      ]
    });
    return { title, description, canonicalHref, jsonLd };
  }


  // ── SPO profile: /spos/:actorId ───────────────────────────────────────────
  const spoMatch = canonicalPath.match(/^\/spos\/(.+)$/);
  if (spoMatch) {
    const aid = decodeURIComponent(spoMatch[1]);
    const spo = (snapshot.spos || []).find((s) => s.id === aid) || null;
    const name = spo?.name || null;
    const display = name || `${aid.slice(0, 14)}…`;
    const title = `${display} — SPO Profile | Civitas`;
    const description = `Governance voting history and accountability score for Cardano Stake Pool ${display}.`;
    const jsonLd = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "SPO Dashboard", item: `${base}/spos` },
        { "@type": "ListItem", position: 2, name: display, item: canonicalHref }
      ]
    });
    return { title, description, canonicalHref, jsonLd };
  }

  // ── Committee profile: /committee/:actorId ────────────────────────────────
  const ccMatch = canonicalPath.match(/^\/committee\/(.+)$/);
  if (ccMatch) {
    const aid = decodeURIComponent(ccMatch[1]);
    const member = (snapshot.committeeMembers || []).find((m) => m.id === aid) || null;
    const name = member?.name || null;
    const display = name || `${aid.slice(0, 14)}…`;
    const title = `${display} — Committee Member Profile | Civitas`;
    const description = `Constitutionality votes, participation rate, and accountability for CC member ${display}.`;
    const jsonLd = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Constitutional Committee", item: `${base}/committee` },
        { "@type": "ListItem", position: 2, name: display, item: canonicalHref }
      ]
    });
    return { title, description, canonicalHref, jsonLd };
  }

  // ── Static routes ─────────────────────────────────────────────────────────
  const staticMeta = {
    "/":           { title: "Governance Actions | Civitas", description: "All active and historical Cardano governance proposals — filter by type, status, and voting outcome." },
    "/actions":    { title: "Governance Actions | Civitas", description: "All active and historical Cardano governance proposals — filter by type, status, and voting outcome." },
    "/dreps":      { title: "DRep Dashboard | Civitas", description: "Browse all Cardano Delegated Representatives — voting records, accountability scores, rationale coverage, and delegation stats." },
    "/spos":       { title: "SPO Dashboard | Civitas", description: "Cardano Stake Pool Operator governance participation — voting records, accountability scores, and delegation status." },
    "/committee":  { title: "Constitutional Committee | Civitas", description: "Cardano Constitutional Committee member voting records, constitutionality assessments, and participation metrics." },
    "/treasury":   { title: "Treasury | Civitas", description: "Monitor Cardano treasury withdrawal proposals, net change limit status, and enacted budget transactions." },
    "/stats":      { title: "Governance Statistics | Civitas", description: "Epoch-by-epoch Cardano governance analytics: DRep participation rates, SPO voting trends, proposal outcomes, and Nakamoto coefficients." },
    "/constitution":{ title: "Cardano Constitution | Civitas", description: "Read and search the full Cardano Constitution, ratified on-chain. Navigate by section, verify hash integrity, and compare versions." },
    "/surveys":    { title: "Governance Surveys | Civitas", description: "CIP-0179 v5 on-chain surveys for Cardano governance participants." },
    "/guide":      { title: "Governance Guide | Civitas", description: "A practical guide to Cardano governance: DRep voting, proposal types, SPO roles, Constitutional Committee duties, and how to participate." },
    "/about":      { title: "About Civitas | Civitas", description: "Learn why Civitas was built — making Cardano governance transparent, accessible, and accountable." },
    "/ncl":        { title: "Net Change Limit | Civitas", description: "Track Cardano's Net Change Limit and current treasury balance." },
  };
  const meta = staticMeta[canonicalPath] || {
    title: "Civitas — Cardano Governance Dashboard",
    description: "Track Cardano governance proposals, DRep voting records, SPO participation, and Constitutional Committee decisions in real time."
  };
  const jsonLd = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "Civitas",
    description: "Cardano governance tracking dashboard",
    url: `${base}/`
  });
  return { title: meta.title, description: meta.description, canonicalHref, jsonLd };
}

/**
 * Inject SEO meta tags into the SPA index.html for a given request path.
 * Replaces <title>, <meta name="description">, OG/Twitter tags, canonical link,
 * and injects a JSON-LD <script> block.
 */
function injectSeoMeta(requestUrl, html) {
  try {
    const pathname = requestUrl.split("?")[0];
    const { title, description, canonicalHref, jsonLd } = resolveSeoForPath(pathname);
    const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

    let out = html;
    // Replace <title>
    out = out.replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
    // Replace meta description
    out = out.replace(/(<meta\s+name="description"\s+content=")[^"]*(")/i, `$1${esc(description)}$2`);
    // Replace OG title
    out = out.replace(/(<meta\s+property="og:title"\s+content=")[^"]*(")/i, `$1${esc(title)}$2`);
    // Replace OG description
    out = out.replace(/(<meta\s+property="og:description"\s+content=")[^"]*(")/i, `$1${esc(description)}$2`);
    // Replace OG url
    out = out.replace(/(<meta\s+property="og:url"\s+content=")[^"]*(")/i, `$1${esc(canonicalHref)}$2`);
    // Replace twitter title
    out = out.replace(/(<meta\s+name="twitter:title"\s+content=")[^"]*(")/i, `$1${esc(title)}$2`);
    // Replace twitter description
    out = out.replace(/(<meta\s+name="twitter:description"\s+content=")[^"]*(")/i, `$1${esc(description)}$2`);
    // Replace canonical href
    out = out.replace(/(<link\s+rel="canonical"\s+href=")[^"]*(")/i, `$1${esc(canonicalHref)}$2`);
    // Inject JSON-LD before </head>
    if (jsonLd) {
      out = out.replace("</head>", `  <script type="application/ld+json">${jsonLd}</script>\n</head>`);
    }
    return out;
  } catch {
    return html; // never break serving on injection errors
  }
}

function serveStatic(req, res) {
  const root = fs.existsSync(path.join(FRONTEND_DIST_PATH, "index.html")) ? FRONTEND_DIST_PATH : __dirname;
  let requestPath = req.url === "/" ? "/index.html" : req.url;
  requestPath = requestPath.split("?")[0];
  const filePath = path.join(root, requestPath);
  if (!filePath.startsWith(root)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.readFile(filePath, (error, content) => {
    if (!error) {
      const ext = path.extname(filePath).toLowerCase();
      // The home page is index.html itself; it gets the same server-side meta
      // injection as every SPA route, so crawlers see the real canonical.
      if (root === FRONTEND_DIST_PATH && path.basename(filePath).toLowerCase() === "index.html" && ext === ".html") {
        const injected = injectSeoMeta(req.url, content.toString("utf8"));
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
        res.end(injected);
        return;
      }
      // Vite outputs content-hashed filenames (e.g. main-Ab3xY1.js) for all
      // assets under /assets/. These can be cached indefinitely — if the content
      // changes, the hash changes and the browser fetches a fresh URL.
      const isHashedAsset = /\/assets\/[^/]+\.[a-f0-9]{8,}\.(js|css|svg|png|woff2?)$/i.test(filePath);
      const cacheControl = isHashedAsset
        ? "public, max-age=31536000, immutable"
        : "no-cache";
      res.writeHead(200, {
        "Content-Type": contentTypes[ext] || "application/octet-stream",
        "Cache-Control": cacheControl,
      });
      res.end(content);
      return;
    }
    if (root === FRONTEND_DIST_PATH) {
      const spaIndex = path.join(FRONTEND_DIST_PATH, "index.html");
      fs.readFile(spaIndex, (idxErr, idxContent) => {
        if (idxErr) {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        // ── Server-side meta injection ──────────────────────────────────────
        // Inject page-specific <title>, <meta>, and JSON-LD into the HTML
        // before sending it so crawlers and social bots see real metadata
        // without needing to execute JavaScript.
        const injected = injectSeoMeta(req.url, idxContent.toString("utf8"));
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
        res.end(injected);
      });
      return;
    }
    res.writeHead(404);
    res.end("Not Found");
  });
}

async function runStartupInitialization() {
  refreshCommitteeRoster();
  setInterval(() => { if (committeeRosterIsStale()) refreshCommitteeRoster(); }, 5 * 60 * 1000).unref?.();
  if (SKIP_BOOT_HYDRATION) {
    console.log("Boot hydration skipped (SKIP_BOOT_HYDRATION=true).");
    if (SNAPSHOT_REMOTE_URL) {
      fetchRemoteSnapshot(SNAPSHOT_REMOTE_URL)
        .then((remoteSnapshot) => {
          if (!remoteSnapshot) return;
          if (applyRemoteSnapshot(remoteSnapshot)) {
            console.log(
              `Loaded remote snapshot from ${SNAPSHOT_REMOTE_URL} (epoch ${remoteSnapshot.latestEpoch || "?"}).`
            );
          }
        })
        .catch(() => null);
    }
    if (AUTO_START_SCHEDULER) {
      startScheduler();
    } else {
      console.log("Auto scheduler startup disabled (AUTO_START_SCHEDULER=false).");
    }
    return;
  }
  // Fast startup path: load existing snapshot/caches for immediate UI responses,
  // but skip expensive warmups/backfills that can block the event loop.
  loadSnapshotFromDisk();
  if (!snapshotIsComplete(snapshot)) {
    loadSeedSnapshot();
  }
  loadVoteTxTimeCache();
  loadVoteTxRationaleCache();
  loadSpoProfileCache();
  loadDrepMetaCache();
  loadNclCacheFromDisk();
  backfillVoteTimestampsFromCache(snapshot.dreps, snapshot.proposalInfo);
  backfillVoteTimestampsFromCache(snapshot.committeeMembers, snapshot.proposalInfo);
  backfillVoteTimestampsFromCache(snapshot.spos, snapshot.proposalInfo);
  refreshAllThresholdInfo(snapshot);
  // Persist normalized startup snapshot once; avoid heavy history backfill here.
  if (snapshot?.generatedAt) {
    saveSnapshotToDisk(snapshot);
  }
  if (AUTO_START_SCHEDULER) {
    startScheduler();
  } else {
    console.log("Auto scheduler startup disabled (AUTO_START_SCHEDULER=false).");
  }
}

// ── CIP helpers ───────────────────────────────────────────────────────────

function parseCipFrontMatter(raw) {
  const match = String(raw || "").match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const lines = match[1].split(/\r?\n/);
  const result = {};
  let currentKey = null;
  for (const line of lines) {
    // Indented list item (Authors, Discussions, etc.)
    if (currentKey && /^\s+-\s/.test(line)) {
      if (!Array.isArray(result[currentKey])) result[currentKey] = [];
      result[currentKey].push(line.replace(/^\s+-\s*/, "").trim());
      continue;
    }
    // Reset list context on non-indented lines
    if (/^\S/.test(line)) {
      const colonIdx = line.indexOf(":");
      if (colonIdx > 0) {
        currentKey = line.slice(0, colonIdx).trim();
        const value = line.slice(colonIdx + 1).trim();
        result[currentKey] = value === "" ? [] : value;
      }
    }
  }
  return result;
}

function stripCipFrontMatter(raw) {
  return String(raw || "").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

function cipFolderToNumber(folderName) {
  const n = parseInt(String(folderName || "").replace(/^(?:CIP|CPS)-0*/, "") || "0", 10);
  return Number.isFinite(n) ? n : 0;
}

async function fetchCipIndex() {
  const headers = { "Accept": "application/vnd.github.v3+json", "User-Agent": "civitas-app" };
  if (GITHUB_TOKEN) headers["Authorization"] = `token ${GITHUB_TOKEN}`;
  const listRes = await fetch(
    "https://api.github.com/repos/cardano-foundation/CIPs/contents/",
    { headers }
  );
  if (!listRes.ok) throw new Error(`GitHub API error ${listRes.status} fetching CIP list`);
  const items = await listRes.json();
  const cipFolders = items
    .filter((item) => item.type === "dir" && /^(?:CIP|CPS)-\d/.test(item.name))
    .map((item) => item.name)
    .sort();

  const cips = [];
  for (let i = 0; i < cipFolders.length; i += CIP_FETCH_BATCH) {
    const batch = cipFolders.slice(i, i + CIP_FETCH_BATCH);
    const results = await Promise.all(batch.map(async (folder) => {
      try {
        const rawUrl = `https://raw.githubusercontent.com/cardano-foundation/CIPs/master/${folder}/README.md`;
        const r = await fetch(rawUrl, { headers: { "User-Agent": "civitas-app" } });
        if (!r.ok) return null;
        const text = await r.text();
        const fm = parseCipFrontMatter(text);
        return {
          id: folder,
          type: folder.startsWith("CPS-") ? "CPS" : "CIP",
          number: cipFolderToNumber(folder),
          title: String(fm.Title || fm.title || folder).trim(),
          status: String(fm.Status || fm.status || "").trim(),
          category: String(fm.Category || fm.category || "").trim(),
          created: String(fm.Created || fm.created || "").trim(),
        };
      } catch {
        return null;
      }
    }));
    cips.push(...results.filter(Boolean));
  }
  // Alphabetical by folder id: all CIP-* before CPS-*, each group by number
  return cips.sort((a, b) => a.id.localeCompare(b.id));
}

async function fetchCipContent(cipId) {
  const rawUrl = `https://raw.githubusercontent.com/cardano-foundation/CIPs/master/${cipId}/README.md`;
  const r = await fetch(rawUrl, { headers: { "User-Agent": "civitas-app" } });
  if (!r.ok) return null;
  const raw = await r.text();
  const fm = parseCipFrontMatter(raw);
  const content = stripCipFrontMatter(raw);
  return {
    id: cipId,
    number: cipFolderToNumber(cipId),
    title: String(fm.Title || fm.title || cipId).trim(),
    status: String(fm.Status || fm.status || "").trim(),
    category: String(fm.Category || fm.category || "").trim(),
    authors: Array.isArray(fm.Authors) ? fm.Authors : (fm.Authors ? [fm.Authors] : []),
    created: String(fm.Created || fm.created || "").trim(),
    license: String(fm.License || fm.license || "").trim(),
    frontMatter: fm,
    content,
  };
}

// ── Cardano Advent calendar (civitasexplorer.com/advent/) ────────────────────
// The calendar is its own Vite app in ./advent, built with `npm run build:advent`
// into ./advent/dist. It reads chain data from Koios through /advent/koios/<net>/…
// (Koios's responses lack CORS headers, so the browser can't call it directly).
// Set KOIOS_API_TOKEN to send a Koios bearer token and get a higher rate limit.
const ADVENT_PREFIX = "/advent/";
const ADVENT_DIST_PATH = path.join(__dirname, "advent", "dist");
const ADVENT_KOIOS = {
  mainnet: "https://api.koios.rest/api/v1",
  preprod: "https://preprod.koios.rest/api/v1",
  preview: "https://preview.koios.rest/api/v1",
};
const ADVENT_TYPES = {
  ...contentTypes,
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

async function adventKoios(req, res, url, net, rest) {
  if (req.method !== "GET" && req.method !== "POST" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, POST, HEAD" });
    res.end();
    return;
  }
  try {
    let body;
    if (req.method === "POST") {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1_000_000) {
          res.writeHead(413, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Request too large." }));
          return;
        }
        chunks.push(chunk);
      }
      body = Buffer.concat(chunks);
    }
    const headers = { accept: req.headers.accept || "application/json" };
    if (req.headers["content-type"]) headers["content-type"] = req.headers["content-type"];
    if (process.env.KOIOS_API_TOKEN) headers.authorization = `Bearer ${process.env.KOIOS_API_TOKEN}`;
    const upstream = await fetch(`${ADVENT_KOIOS[net]}/${rest}${url.search}`, {
      method: req.method,
      headers,
      body,
      signal: AbortSignal.timeout(45_000),
    });
    const out = {
      "Content-Type": upstream.headers.get("content-type") || "application/json",
      "Cache-Control": "no-store",
    };
    for (const h of ["content-range", "retry-after"]) {
      const v = upstream.headers.get(h);
      if (v) out[h] = v;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.writeHead(upstream.status, out);
    res.end(req.method === "HEAD" ? undefined : buf);
  } catch (e) {
    console.warn("[advent] Koios proxy:", e?.message || e);
    res.writeHead(502, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Koios is unreachable right now." }));
  }
}

/**
 * Serves a Vite app built into `dist` and mounted at `prefix`: its files, and
 * its page for any other address so the app's own router can take it.
 */
function serveBuiltApp(req, res, url, { prefix, dist, missing }) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" });
    res.end();
    return;
  }
  let rel;
  try {
    rel = decodeURIComponent(url.pathname.slice(prefix.length)) || "index.html";
  } catch {
    res.writeHead(400);
    res.end("Bad Request");
    return;
  }
  const filePath = path.join(dist, rel);
  if (!filePath.startsWith(dist + path.sep)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  const send = (file, content) => {
    const ext = path.extname(file).toLowerCase();
    // Vite puts content-hashed files under assets/; everything else may change on deploy.
    const hashed = rel.startsWith("assets/") && file === filePath;
    res.writeHead(200, {
      "Content-Type": ADVENT_TYPES[ext] || "application/octet-stream",
      "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    });
    res.end(req.method === "HEAD" ? undefined : content);
  };
  fs.readFile(filePath, (error, content) => {
    if (!error) return send(filePath, content);
    // Unknown file-like paths are a 404; anything else gets the app's page.
    if (path.extname(rel)) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const index = path.join(dist, "index.html");
    fs.readFile(index, (idxErr, idx) => {
      if (idxErr) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(missing);
        return;
      }
      send(index, idx);
    });
  });
}

function serveAdvent(req, res, url) {
  serveBuiltApp(req, res, url, {
    prefix: ADVENT_PREFIX,
    dist: ADVENT_DIST_PATH,
    missing: "The advent calendar hasn't been built on this server (npm run build:advent).",
  });
}

/** True when the request was handled as part of the advent calendar. */
function handleAdvent(req, res, url) {
  if (url.pathname === "/advent") {
    res.writeHead(301, { Location: ADVENT_PREFIX + url.search });
    res.end();
    return true;
  }
  if (!url.pathname.startsWith(ADVENT_PREFIX)) return false;
  if (handleAdventProgress(req, res, url, { readJsonBody, getClientIp })) return true;
  const m = url.pathname.match(/^\/advent\/koios\/(mainnet|preprod|preview)\/(.*)$/);
  if (m) {
    void adventKoios(req, res, url, m[1], m[2]);
    return true;
  }
  serveAdvent(req, res, url);
  return true;
}

// ── NCL circles (civitasexplorer.com/circles/) ───────────────────────────────
// The 2027 NCL survey is its own Vite app in ./circles (a rebranded Tessera),
// built with `npm run build:circles` into ./circles/frontend/app/dist. Some
// of its addresses need a server: a share link's preview page and image, the
// circles collected by other sites, and hosting a respondent's rationale on
// IPFS with BLOCKFROST_IPFS_KEY. The app's own module answers them
// (TypeScript, run through Node's type stripping), configured with what the
// build wrote to dist/deployment.json so server and bundle agree.
const CIRCLES_PREFIX = "/circles/";
const CIRCLES_APP_PATH = path.join(__dirname, "circles", "frontend", "app");
const CIRCLES_DIST_PATH = path.join(CIRCLES_APP_PATH, "dist");
const CIRCLES_MISSING = "The NCL circles app hasn't been built on this server (npm run build:circles).";
let circlesRoutesPromise = null;
function circlesRoutes() {
  if (!circlesRoutesPromise) {
    circlesRoutesPromise = (async () => {
      const deployment = JSON.parse(
        await fs.promises.readFile(path.join(CIRCLES_DIST_PATH, "deployment.json"), "utf8")
      );
      const routes = await import(pathToFileURL(path.join(CIRCLES_APP_PATH, "share", "routes.ts")).href);
      return routes.circlesRoutes({
        backend: deployment.indexerUrl,
        base: CIRCLES_PREFIX.slice(0, -1),
        ipfsKey: BLOCKFROST_IPFS_KEY || undefined
      });
    })();
    // A failed load (the app not built yet) is retried on the next request.
    circlesRoutesPromise.catch(() => {
      circlesRoutesPromise = null;
    });
  }
  return circlesRoutesPromise;
}

/** True when the request was handled as part of the NCL circles app. */
function handleCircles(req, res, url) {
  if (url.pathname === "/circles") {
    res.writeHead(301, { Location: CIRCLES_PREFIX + url.search });
    res.end();
    return true;
  }
  if (!url.pathname.startsWith(CIRCLES_PREFIX)) return false;
  const rest = url.pathname.slice(CIRCLES_PREFIX.length);
  // Hosting a respondent's rationale is the one route that takes a POST; the
  // app's module answers for the method itself.
  const pinning = rest === "pin-rationale";
  if (pinning || rest === "external-circles.json" || rest === "drep-power.json" || rest === "card.png" || rest.startsWith("share/")) {
    if (!pinning && req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" });
      res.end();
      return true;
    }
    circlesRoutes()
      .then((routes) => routes(req, res))
      .then((handled) => {
        if (handled) return;
        res.writeHead(404);
        res.end("Not Found");
      })
      .catch((e) => {
        console.warn("[circles]", e?.message || e);
        if (!res.headersSent) res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(CIRCLES_MISSING);
      });
    return true;
  }
  serveBuiltApp(req, res, url, { prefix: CIRCLES_PREFIX, dist: CIRCLES_DIST_PATH, missing: CIRCLES_MISSING });
  return true;
}

// ── Civitas closes on Dec 1, 2026 00:00 UTC ──────────────────────────────────
// From then on only the advent calendar (/advent/) and the NCL circles
// (/circles/) stay up: every other page redirects to the calendar and the API answers 410 Gone. /api/health keeps working so
// Render's health check stays green. CIVITAS_CLOSES_AT (any date Date.parse
// understands) moves the moment, e.g. for testing; "never" turns it off.
const CIVITAS_CLOSES_AT = (() => {
  const raw = String(process.env.CIVITAS_CLOSES_AT || "2026-12-01T00:00:00Z").trim();
  if (raw.toLowerCase() === "never") return Infinity;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : Date.parse("2026-12-01T00:00:00Z");
})();

/** True when the request was answered because Civitas has closed. */
function handleClosed(req, res, url) {
  if (Date.now() < CIVITAS_CLOSES_AT) return false;
  if (url.pathname === "/api/health") return false;
  if (url.pathname === "/robots.txt") {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" });
    res.end("User-agent: *\nAllow: /advent/\nAllow: /circles/\nDisallow: /api/\n");
    return true;
  }
  if (url.pathname.startsWith("/api/")) {
    res.writeHead(410, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ error: "Civitas has closed. Visit /advent/ for the Cardano Advent calendar." }));
    return true;
  }
  // Temporary (302), so browsers don't remember it forever if the site comes back.
  res.writeHead(302, { Location: ADVENT_PREFIX, "Cache-Control": "no-store" });
  res.end();
  return true;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (handleAdvent(req, res, url)) return;
  if (handleCircles(req, res, url)) return;
  if (handleClosed(req, res, url)) return;

  if (req.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    });
    res.end();
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/health") {
    json(res, 200, { ok: true, hasBlockfrostKey: Boolean(BLOCKFROST_API_KEY) });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/network") {
    try {
      const epochData = await blockfrostGet("/epochs/latest").catch(() => null);
      const url2 = String(BLOCKFROST_BASE_URL || "");
      const network = url2.includes("preprod") ? "preprod"
        : url2.includes("preview") ? "preview"
        : "mainnet";
      json(res, 200, { network, currentEpoch: epochData?.epoch ?? null });
    } catch (e) {
      json(res, 500, { error: e?.message });
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/wallet-delegation") {
    const rewardAddress = String(url.searchParams.get("rewardAddress") || "").trim();
    if (!rewardAddress) {
      json(res, 400, { error: "rewardAddress query parameter is required." });
      return;
    }
    if (!BLOCKFROST_API_KEY) {
      json(res, 503, { error: "Blockfrost API key is not configured on the server." });
      return;
    }

    const rewardNetwork = inferRewardAddressNetwork(rewardAddress);
    const configuredNetwork = String(CONFIGURED_BLOCKFROST_NETWORK || "unknown").toLowerCase();
    const configuredIsMainnet = configuredNetwork === "mainnet";
    if (
      rewardNetwork !== "unknown" &&
      configuredNetwork !== "unknown" &&
      configuredNetwork !== rewardNetwork &&
      !(configuredIsMainnet && rewardNetwork === "mainnet") &&
      !(!configuredIsMainnet && rewardNetwork === "testnet")
    ) {
      json(res, 400, {
        error: "Reward address network does not match server network.",
        data: {
          rewardAddress,
          rewardNetwork,
          serverNetwork: configuredNetwork
        }
      });
      return;
    }

    const cacheKey = `${configuredNetwork}:${rewardAddress.toLowerCase()}`;
    const cached = walletDelegationCache.get(cacheKey);
    if (cached && Number(cached.expiresAt || 0) > Date.now()) {
      json(res, 200, cached.value);
      return;
    }

    try {
      const account = await blockfrostGet(`/accounts/${rewardAddress}`);
      const drepId = String(account?.drep_id || "").trim();
      const payload = {
        ok: true,
        rewardAddress,
        network: configuredNetwork,
        delegatedDrepLiteralRaw: drepId,
        delegatedDrepLiteral: normalizeLiteral(drepId),
        delegationStatus: classifySpoDelegationStatusFromDrepId(drepId)
      };
      walletDelegationCache.set(cacheKey, {
        value: payload,
        expiresAt: Date.now() + Math.max(5_000, WALLET_DELEGATION_CACHE_TTL_MS)
      });
      json(res, 200, payload);
    } catch (error) {
      const message = String(error?.message || "Failed to lookup wallet delegation.");
      const notFound = message.includes("Blockfrost 404");
      json(res, notFound ? 404 : 502, {
        error: notFound
          ? "Reward account was not found on this network."
          : "Failed to lookup wallet delegation.",
        details: message
      });
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/epoch-calendar.ics") {
    const fromEpoch = Number(url.searchParams.get("from") || 0);
    const toEpoch = Number(url.searchParams.get("to") || 0);
    const scope = String(url.searchParams.get("scope") || "").trim().toLowerCase();
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").trim();
    const proto = String(req.headers["x-forwarded-proto"] || (host.includes("localhost") ? "http" : "https")).split(",")[0].trim();
    const baseUrl = host ? `${proto}://${host}` : "";
    const content = buildEpochCalendarIcs(snapshot, fromEpoch, toEpoch, { scope, baseUrl });
    res.writeHead(200, {
      "Content-Type": "text/calendar; charset=utf-8",
      "Cache-Control": "public, max-age=900",
      "Access-Control-Allow-Origin": "*"
    });
    res.end(content);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/accountability") {
    const requestedSnapshot = String(url.searchParams.get("snapshot") || "").trim();
    const requestedView = String(url.searchParams.get("view") || "all").trim().toLowerCase();
    const focusedProposalId = String(url.searchParams.get("proposalId") || "").trim();
    const view = ["all", "drep", "spo", "committee", "actions", "stats"].includes(requestedView)
      ? requestedView
      : "all";
    const includeDreps = view === "all" || view === "drep" || view === "stats";
    const includeCommittee = view === "all" || view === "committee" || view === "stats";
    const includeSpos = view === "all" || view === "spo" || view === "stats";
    const allowSpoEnrichment = view === "all" || view === "spo" || view === "stats";
    const compactDashboardView = view === "drep" || view === "spo" || view === "committee" || view === "stats";
    const compactActionsView = view === "actions";
    const historical = requestedSnapshot ? readSnapshotFromHistory(requestedSnapshot) : null;
    const sourceSnapshot = historical || snapshot;
    if (committeeRoster.at === 0) await refreshCommitteeRoster();
    else if (committeeRosterIsStale()) refreshCommitteeRoster();
    if (view === "actions") {
      const proposalInfo = compactProposalInfoForDashboard(sourceSnapshot?.proposalInfo || {});
      const drepsRaw = Array.isArray(sourceSnapshot?.dreps) ? sourceSnapshot.dreps : [];
      const committeeRaw = normalizeCommitteeMembersForApi(sourceSnapshot?.committeeMembers || [], sourceSnapshot?.latestEpoch, sourceSnapshot?.proposalInfo);
      const sposRaw = Array.isArray(sourceSnapshot?.spos) ? sourceSnapshot.spos : [];
      if (focusedProposalId) {
        await enrichProposalRationaleSignalsForActors({
          proposalId: focusedProposalId,
          proposalInfo: sourceSnapshot?.proposalInfo || {},
          dreps: drepsRaw,
          committeeMembers: committeeRaw,
          spos: sposRaw
        });
      }
      const hasSpecialDreps = sourceSnapshot?.specialDreps && Object.keys(sourceSnapshot.specialDreps).length > 0;
      const specialDreps = hasSpecialDreps ? sourceSnapshot.specialDreps : (specialDrepsCache.value || {});
      json(res, 200, {
        schemaVersion: sourceSnapshot?.schemaVersion || SNAPSHOT_SCHEMA_VERSION,
        network: sourceSnapshot?.network || CONFIGURED_BLOCKFROST_NETWORK,
        generatedAt: sourceSnapshot?.generatedAt || null,
        latestEpoch: sourceSnapshot?.latestEpoch || null,
        drepParticipationStartEpoch: sourceSnapshot?.drepParticipationStartEpoch || null,
        thresholdContext: sourceSnapshot?.thresholdContext || {},
        proposalInfo,
        dreps: compactActorsForDashboard(drepsRaw),
        committeeMembers: compactActorsForDashboard(committeeRaw),
        specialDreps,
        spos: compactActorsForDashboard(sposRaw),
        view,
        snapshotKey: requestedSnapshot || "",
        historical: Boolean(historical),
        syncing: syncState.syncing,
        lastSyncStartedAt: syncState.lastStartedAt,
        lastSyncCompletedAt: syncState.lastCompletedAt,
        lastSyncError: syncState.lastError,
        syncTotalProposals: syncState.totalProposals,
        syncScannedProposals: syncState.scannedProposals,
        syncProcessedProposals: syncState.processedProposals,
        pendingSnapshotReady: Boolean(pendingSnapshot),
        pendingSnapshotBuiltAt
      });
      return;
    }
    const sourceKey = [
      requestedSnapshot || "latest",
      sourceSnapshot?.generatedAt || "",
      sourceSnapshot?.latestEpoch || 0,
      sourceSnapshot?.processedProposalCount || 0
    ].join(":");
    const isActionsView = view === "actions";
    let committeeMembersRaw = includeCommittee
      ? normalizeCommitteeMembersForApi(sourceSnapshot?.committeeMembers || [], sourceSnapshot?.latestEpoch, sourceSnapshot?.proposalInfo)
      : [];
    if ((view === "committee" || view === "all") && !isActionsView && committeeMembersRaw.length > 0) {
      const enrichTask = getCommitteeRowsWithCgovRationaleCached(
        committeeMembersRaw,
        sourceSnapshot?.proposalInfo || {},
        sourceKey
      );
      if (view === "committee") {
        const raceResult = await Promise.race([
          enrichTask.then((rows) => ({ ready: true, rows })),
          sleep(200).then(() => ({ ready: false, rows: null }))
        ]);
        if (raceResult.ready && Array.isArray(raceResult.rows)) {
          committeeMembersRaw = raceResult.rows;
        }
      } else {
        committeeMembersRaw = await enrichTask;
      }
    }
    const committeeMembers = compactDashboardView ? compactActorsForDashboard(committeeMembersRaw) : committeeMembersRaw;
    const hasSpecialDreps = sourceSnapshot.specialDreps && Object.keys(sourceSnapshot.specialDreps).length > 0;
    let specialDreps = includeDreps
      ? (hasSpecialDreps ? sourceSnapshot.specialDreps : (specialDrepsCache.value || {}))
      : {};
    if (includeDreps && !hasSpecialDreps && (!specialDreps || Object.keys(specialDreps).length === 0)) {
      fetchSpecialDreps(false).catch(() => null);
      specialDreps = {};
    }
    let spos = includeSpos ? (Array.isArray(sourceSnapshot?.spos) ? sourceSnapshot.spos : []) : [];
    if (includeSpos && allowSpoEnrichment && !historical && Array.isArray(spos) && spos.length > 0) {
      mergeSpoDelegationFromProfile(spos);
    }
    if (includeSpos && allowSpoEnrichment && !historical && spos.length === 0) {
      const spoFallbackLimit = SPO_FALLBACK_LIMIT > 0 ? SPO_FALLBACK_LIMIT : 400;
      if (spoFallbackCache.rows.length > 0) {
        spos = spoFallbackCache.rows.slice(0, spoFallbackLimit);
      } else {
        triggerSpoFallbackRefresh(spoFallbackLimit);
        const refreshed = await spoFallbackRefreshPromise.catch(() => []);
        if (Array.isArray(refreshed) && refreshed.length > 0) {
          spos = refreshed;
        }
      }
    }
    if (includeSpos && allowSpoEnrichment && !historical && Array.isArray(spos) && spos.length > 0 && view === "spo") {
      let totalPower = 0;
      let unknownPower = 0;
      for (const row of spos) {
        const power = Number(row?.votingPowerAda || 0);
        if (!Number.isFinite(power) || power <= 0) continue;
        totalPower += power;
        if (String(row?.delegationStatus || "").trim() === "Unknown") unknownPower += power;
      }
      const unknownShare = totalPower > 0 ? unknownPower / totalPower : 0;
      const staleWarm = Date.now() - Number(spoDelegationWarmAt || 0) > 30 * 60 * 1000;
      if (unknownShare > 0.12 && staleWarm) {
        const warmPromise = triggerSpoDelegationWarm(spos);
        await Promise.race([warmPromise, sleep(8000)]);
        mergeSpoDelegationFromProfile(spos);
      }
    }
    if (includeSpos && allowSpoEnrichment && !historical) {
      const refreshAgeMs = Date.now() - Number(spoFallbackCache.fetchedAt || 0);
      const refreshStale = spoFallbackCache.rows.length === 0 || refreshAgeMs > 15 * 60 * 1000;
      const roster = SPO_FALLBACK_LIMIT > 0
        ? spoFallbackCache.rows.slice(0, SPO_FALLBACK_LIMIT)
        : spoFallbackCache.rows;
      if (refreshStale) {
        triggerSpoFallbackRefresh(SPO_FALLBACK_LIMIT);
      }
      if (Array.isArray(roster) && roster.length > 0) {
        const rosterById = new Map(
          roster
            .map((row) => [String(row?.id || "").trim(), row])
            .filter(([id]) => Boolean(id))
        );
        for (const row of Array.isArray(spos) ? spos : []) {
          const profile = rosterById.get(String(row?.id || "").trim());
          if (!profile) continue;
          if (!row.name && profile.name) row.name = String(profile.name || "").trim();
          if (!row.homepage && profile.homepage) row.homepage = String(profile.homepage || "").trim();
          if ((!row.delegatedDrepLiteralRaw || !row.delegationStatus || row.delegationStatus === "Unknown") && profile.delegationStatus) {
            row.delegatedDrepLiteralRaw = String(profile.delegatedDrepLiteralRaw || "").trim();
            row.delegatedDrepLiteral = String(profile.delegatedDrepLiteral || "").trim();
            row.delegationStatus = String(profile.delegationStatus || "").trim() || "Unknown";
          }
          if ((row.votingPowerAda === null || row.votingPowerAda === undefined || row.votingPowerAda <= 0) && Number(profile.votingPowerAda || 0) > 0) {
            row.votingPowerAda = Number(profile.votingPowerAda);
          }
        }
        const seen = new Set((Array.isArray(spos) ? spos : []).map((row) => String(row?.id || "").trim()));
        for (const pool of roster) {
          const poolId = String(pool?.id || "").trim();
          if (!poolId || seen.has(poolId)) continue;
          seen.add(poolId);
          spos.push({
            id: poolId,
            name: String(pool?.name || "").trim(),
            homepage: String(pool?.homepage || "").trim(),
            status: String(pool?.status || "").trim().toLowerCase() || "registered",
            delegatedDrepLiteralRaw: String(pool?.delegatedDrepLiteralRaw || "").trim(),
            delegatedDrepLiteral: String(pool?.delegatedDrepLiteral || "").trim(),
            delegationStatus: String(pool?.delegationStatus || "").trim() || "Unknown",
            transparencyScore: null,
            consistency: 0,
            totalEligibleVotes: 0,
            firstVoteBlockTime: Number.MAX_SAFE_INTEGER,
            votingPowerAda: Number.isFinite(Number(pool?.votingPowerAda)) ? Math.max(0, Number(pool.votingPowerAda)) : 0,
            votes: []
          });
        }
        spos.sort((a, b) => {
          const voteDelta = Number((b?.votes || []).length) - Number((a?.votes || []).length);
          if (voteDelta !== 0) return voteDelta;
          return Number(b.votingPowerAda || 0) - Number(a.votingPowerAda || 0);
        });
      }
    }
    const drepsRaw = includeDreps ? (Array.isArray(sourceSnapshot?.dreps) ? sourceSnapshot.dreps : []) : [];
    // Hydrate vote timestamps only for Committee dashboard view.
    // Running this for DRep/SPO/Actions causes large blocking latency.
    if (view === "committee" && includeCommittee) {
      const hydrationTask = triggerCommitteeVoteTimeHydration(
        committeeMembersRaw,
        sourceSnapshot?.proposalInfo || {},
        sourceKey
      );
      // Keep first paint fast; continue hydrating in background if it takes longer.
      await Promise.race([hydrationTask, sleep(200)]);
    }
    const dreps = (compactDashboardView || compactActionsView) ? compactActorsForDashboard(drepsRaw) : drepsRaw;
    const compactSpos = (compactDashboardView || compactActionsView) ? compactActorsForDashboard(spos) : spos;
    const proposalInfoRaw = sourceSnapshot?.proposalInfo || {};
    const proposalInfo = (compactDashboardView || compactActionsView) ? compactProposalInfoForDashboard(proposalInfoRaw) : proposalInfoRaw;

    if (view === "stats") {
      json(res, 200, {
        schemaVersion: sourceSnapshot?.schemaVersion || SNAPSHOT_SCHEMA_VERSION,
        generatedAt: sourceSnapshot?.generatedAt || null,
        latestEpoch: sourceSnapshot?.latestEpoch || null,
        drepParticipationStartEpoch: sourceSnapshot?.drepParticipationStartEpoch || null,
        thresholdContext: sourceSnapshot?.thresholdContext || {},
        proposalInfo,
        dreps,
        committeeMembers,
        specialDreps,
        spos: compactSpos,
        view,
        snapshotKey: requestedSnapshot || "",
        historical: Boolean(historical),
        syncing: syncState.syncing,
        lastSyncStartedAt: syncState.lastStartedAt,
        lastSyncCompletedAt: syncState.lastCompletedAt,
        lastSyncError: syncState.lastError
      });
      return;
    }

    json(res, 200, {
      ...sourceSnapshot,
      proposalInfo,
      dreps,
      committeeMembers,
      specialDreps,
      spos: compactSpos,
      view,
      snapshotKey: requestedSnapshot || "",
      historical: Boolean(historical),
      syncing: syncState.syncing,
      lastSyncStartedAt: syncState.lastStartedAt,
      lastSyncCompletedAt: syncState.lastCompletedAt,
      lastSyncError: syncState.lastError,
      syncTotalProposals: syncState.totalProposals,
      syncScannedProposals: syncState.scannedProposals,
      syncProcessedProposals: syncState.processedProposals,
      pendingSnapshotReady: Boolean(pendingSnapshot),
      pendingSnapshotBuiltAt
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/snapshot-history") {
    const latestChainEpoch = await fetchLatestChainEpoch();
    const fallbackLatest = detectLatestEpochFromSnapshot(snapshot).latest;
    const upperBoundEndedEpoch = Number.isFinite(latestChainEpoch) && latestChainEpoch > 0
      ? latestChainEpoch - 1
      : Math.max(0, Number(fallbackLatest || 0) - 1);
    const history = listSnapshotHistoryFiles()
      .filter((row) => Number.isFinite(row.epoch) && row.epoch > 0 && row.epoch <= upperBoundEndedEpoch)
      .map((row) => ({
      key: row.name,
      epoch: row.epoch || null,
      modifiedAt: new Date(row.mtimeMs).toISOString()
      }));
    json(res, 200, {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      count: history.length,
      backfill: epochBackfillState,
      history
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/drep-delegation-history") {
    const drepId = String(url.searchParams.get("id") || "").trim();
    if (!drepId) {
      json(res, 400, { error: "id parameter required" });
      return;
    }

    // Fetch all epochs for this DRep from Koios
    const rows = [];
    const limit = 1000;
    let offset = 0;
    while (offset < 10000) {
      const query = `/drep_history?drep_id=eq.${encodeURIComponent(drepId)}&order=epoch_no.asc&limit=${limit}&offset=${offset}`;
      const page = await koiosGet(query).catch(() => []);
      if (!Array.isArray(page) || page.length === 0) break;
      rows.push(...page);
      if (page.length < limit) break;
      offset += page.length;
    }

    const epochs = rows
      .filter((r) => Number.isFinite(Number(r?.epoch_no)))
      .map((r) => ({ epoch: Number(r.epoch_no), ada: Number(r.amount || 0) / 1_000_000 }))
      .sort((a, b) => a.epoch - b.epoch);

    // Compute delta vs previous epoch entry
    for (let i = 0; i < epochs.length; i++) {
      const prev = i > 0 ? epochs[i - 1].ada : null;
      if (prev === null) { epochs[i].deltaPct = null; }
      else if (prev <= 0) { epochs[i].deltaPct = epochs[i].ada > 0 ? 100 : 0; }
      else { epochs[i].deltaPct = ((epochs[i].ada - prev) / prev) * 100; }
    }

    // Resolve DRep name from current snapshot
    const drepRow = (snapshot?.dreps || []).find((d) => String(d.id || "") === drepId);
    const name = (drepRow?.name || "").trim() || drepId;

    json(res, 200, { id: drepId, name, epochs });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/drep-delegation-trend") {
    const epochs = Math.min(50, Math.max(1, Number(url.searchParams.get("epochs") || 5)));
    const currentEpoch = Number(snapshot?.latestEpoch || 0);

    if (!currentEpoch || !Array.isArray(snapshot?.dreps)) {
      json(res, 503, { error: "Snapshot not available" });
      return;
    }

    const targetEpoch = currentEpoch - epochs;
    const SPECIAL_IDS = new Set(Object.values(SPECIAL_DREP_IDS));
    let comparedEpoch = null;
    let histPowerById = new Map();

    // Try pre-built snapshot file first
    const historyFiles = listSnapshotHistoryFiles()
      .filter((row) => row.epoch > 0 && row.epoch <= targetEpoch)
      .sort((a, b) => b.epoch - a.epoch);

    const histFile = historyFiles[0] || null;
    const histSnapshot = histFile ? readSnapshotFromHistory(histFile.name) : null;

    if (histSnapshot) {
      comparedEpoch = histFile.epoch;
      for (const d of (histSnapshot.dreps || [])) {
        const id = String(d.id || "").trim();
        if (!id || SPECIAL_IDS.has(id)) continue;
        histPowerById.set(id, Number(d.votingPowerAda || 0));
      }
    } else {
      // Fall back to live Koios drep_history for the target epoch
      comparedEpoch = targetEpoch;
      histPowerById = await fetchDrepPowerForEpoch(targetEpoch).catch(() => new Map());
    }

    const deltas = [];
    for (const d of snapshot.dreps) {
      const id = String(d.id || "").trim();
      if (!id || SPECIAL_IDS.has(id)) continue;
      const current = Number(d.votingPowerAda || 0);
      if (!histPowerById.has(id)) continue; // skip new DReps (no baseline to compare)
      const previous = histPowerById.get(id);
      if (previous <= 0 && current <= 0) continue;
      const deltaAda = current - previous;
      const deltaPct = previous > 0 ? (deltaAda / previous) * 100 : 100;
      const label = (d.name || "").trim() || (id.length > 20 ? id.slice(0, 16) + "…" : id);
      deltas.push({ id, name: label, currentAda: current, previousAda: previous, deltaAda, deltaPct });
    }

    const gainers = deltas.filter((d) => d.deltaAda > 0).sort((a, b) => b.deltaPct - a.deltaPct).slice(0, 10);
    const losers  = deltas.filter((d) => d.deltaAda < 0).sort((a, b) => a.deltaPct - b.deltaPct).slice(0, 10);

    json(res, 200, { currentEpoch, comparedEpoch, periods: epochs, gainers, losers });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/drep-delegators") {
    const drepId = String(url.searchParams.get("id") || "").trim();
    if (!drepId) {
      json(res, 400, { error: "id parameter required" });
      return;
    }
    if (!BLOCKFROST_API_KEY) {
      json(res, 503, { error: "Blockfrost not configured." });
      return;
    }
    const CACHE_TTL_MS = 5 * 60 * 1000;
    const MAX_PAGES = 50; // up to 5,000 delegators per DRep
    const PAGE_SIZE = 100;
    global._drepDelegatorsCache = global._drepDelegatorsCache || {};
    const cache = global._drepDelegatorsCache[drepId];
    if (cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS) {
      json(res, 200, cache.data);
      return;
    }
    try {
      const safeId = encodeURIComponent(drepId);
      const delegators = [];
      let page = 1;
      let truncated = false;
      while (page <= MAX_PAGES) {
        const rows = await blockfrostGet(`/governance/dreps/${safeId}/delegators?count=${PAGE_SIZE}&page=${page}`);
        if (!Array.isArray(rows) || rows.length === 0) break;
        for (const row of rows) {
          const address = String(row?.address || "").trim();
          if (!address) continue;
          delegators.push({ address, amountAda: Math.floor(Number(row?.amount || 0) / 1_000_000) });
        }
        if (rows.length < PAGE_SIZE) break;
        if (page === MAX_PAGES) truncated = true;
        page += 1;
      }
      delegators.sort((a, b) => b.amountAda - a.amountAda);
      const totalAda = delegators.reduce((sum, d) => sum + d.amountAda, 0);
      const payload = { id: drepId, delegatorCount: delegators.length, totalAda, truncated, delegators };
      global._drepDelegatorsCache[drepId] = { fetchedAt: Date.now(), data: payload };
      json(res, 200, payload);
    } catch (e) {
      json(res, 502, { error: e?.message || "Failed to fetch DRep delegators." });
    }
    return;
  }


  if (req.method === "GET" && url.pathname === "/api/ncl") {
    const periodKey = String(url.searchParams.get("period") || "current").trim().toLowerCase();
    const summary = await fetchNclSummary(periodKey, { allowStale: true, refreshInBackground: true });
    const fetchedAt = Number(nclCache.fetchedAt || 0);
    json(res, 200, {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      generatedAt: fetchedAt > 0 ? new Date(fetchedAt).toISOString() : new Date().toISOString(),
      fetchedAt: fetchedAt > 0 ? new Date(fetchedAt).toISOString() : null,
      periods: Object.values(NCL_PERIODS),
      ...summary
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/auth/challenge") {
    const challengeLimit = consumeRateLimit({
      scope: "auth-challenge",
      key: getClientIp(req),
      maxRequests: AUTH_CHALLENGE_RATE_LIMIT_MAX,
      windowMs: AUTH_RATE_LIMIT_WINDOW_MS
    });
    if (!enforceRateLimit(res, challengeLimit, "Too many sign-in attempts. Please try again shortly.")) {
      return;
    }
    const rawHost = String(req.headers.host || "").trim();
    const domain = AUTH_HOST_RE.test(rawHost) ? rawHost : "unknown";
    json(res, 200, { ok: true, payload: issueAuthNonce(domain) });
    return;
  }

  // Registration check for the wallet sign-in: the frontend derives the drep1
  // id from the wallet's CIP-95 key and asks whether it is a registered DRep.
  // Answers 503 when Koios is unreachable so the client can fail closed.
  if (req.method === "GET" && url.pathname === "/api/auth/drep-status") {
    const drepId = String(url.searchParams.get("id") || "").trim();
    if (!/^drep1[0-9a-z]{20,80}$/.test(drepId)) {
      json(res, 400, { ok: false, error: "invalid request" });
      return;
    }
    try {
      const reg = await lookupDrepRegistration(drepId);
      json(res, 200, { ok: true, drepId, ...reg });
    } catch (error) {
      console.error("[auth] drep-status lookup failed:", error?.message || error);
      json(res, 503, { ok: false, error: "lookup failed" });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/auth/verify") {
    const verifyLimit = consumeRateLimit({
      scope: "auth-verify",
      key: getClientIp(req),
      maxRequests: AUTH_VERIFY_RATE_LIMIT_MAX,
      windowMs: AUTH_RATE_LIMIT_WINDOW_MS
    });
    if (!enforceRateLimit(res, verifyLimit, "Too many sign-in attempts. Please try again shortly.")) {
      return;
    }
    let body;
    try {
      body = await readJsonBody(req, 16 * 1024);
    } catch {
      json(res, 400, { ok: false, error: "invalid request" });
      return;
    }
    const role = String(body?.role || "");
    const payload = typeof body?.payload === "string" ? body.payload : "";
    const signatureHex = String(body?.signatureHex || "").toLowerCase();
    const publicKeyHex = String(body?.publicKeyHex || "").toLowerCase();
    if (
      !["drep", "spo", "cc"].includes(role) ||
      !payload || payload.length > 512 ||
      !isHexExact(signatureHex, 128) ||
      !isHexExact(publicKeyHex, 64)
    ) {
      json(res, 400, { ok: false, error: "invalid request" });
      return;
    }
    // Single use: the nonce is burned before the signature check, so a replay
    // of a valid signature fails just like a forged one.
    if (!consumeAuthNonce(payload)) {
      json(res, 401, { ok: false, error: "invalid or expired nonce" });
      return;
    }
    if (!verifyEd25519Raw(signatureHex, publicKeyHex, payload)) {
      json(res, 401, { ok: false, error: "signature verification failed" });
      return;
    }
    // Identity comes only from the verified key, never from the client's claim.
    try {
      const resolved = await resolveAuthIdentity(role, publicKeyHex);
      if (!resolved.ok) {
        json(res, resolved.status, { ok: false, error: resolved.error });
        return;
      }
      json(res, 200, { ok: true, identity: resolved.identity });
    } catch (error) {
      console.error("[auth] on-chain lookup failed:", error?.message || error);
      json(res, 503, { ok: false, error: "lookup failed" });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/bug-report") {
    const bugReportLimit = consumeRateLimit({
      scope: "bug-report",
      key: getClientIp(req),
      maxRequests: BUG_REPORT_RATE_LIMIT_MAX,
      windowMs: BUG_REPORT_RATE_LIMIT_WINDOW_MS
    });
    if (!enforceRateLimit(res, bugReportLimit, "Too many bug report submissions. Please try again shortly.")) {
      return;
    }
    try {
      const body = await readJsonBody(req);
      const title = trimTo(body?.title, 140);
      const description = trimTo(body?.description, 4000);
      const page = trimTo(body?.page, 400);
      const category = trimTo(body?.category, 80) || "other";
      const expected = trimTo(body?.expected, 2000);
      const steps = trimTo(body?.steps, 2000);
      const contact = trimTo(body?.contact, 200);
      const userAgent = trimTo(body?.userAgent, 500);
      const viewport = trimTo(body?.viewport, 80);

      if (title.length < 3) {
        json(res, 400, { error: "Title must be at least 3 characters." });
        return;
      }
      if (description.length < 10) {
        json(res, 400, { error: "Description must be at least 10 characters." });
        return;
      }

      const report = {
        id: `bug_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        createdAt: new Date().toISOString(),
        status: "open",
        title,
        description,
        category,
        page,
        expected,
        steps,
        contact,
        userAgent,
        viewport,
        remoteAddress: trimTo(req.socket?.remoteAddress || "", 120)
      };

      await withBugReportsLock(() => {
        fs.mkdirSync(path.dirname(BUG_REPORTS_PATH), { recursive: true });
        fs.appendFileSync(BUG_REPORTS_PATH, `${JSON.stringify(report)}\n`, "utf8");
      });

      json(res, 201, { ok: true, id: report.id });
      return;
    } catch (error) {
      const msg = String(error?.message || "");
      if (msg === "Payload too large." || msg === "Invalid JSON payload.") {
        json(res, 400, { error: msg });
        return;
      }
      json(res, 500, { error: "Failed to submit bug report." });
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/api/bug-reports") {
    if (!BUG_REPORTS_TOKEN) {
      json(res, 503, { error: "Bug reports admin token is not configured." });
      return;
    }
    if (!isBugReportsAuthorized(req, url)) {
      json(res, 401, { error: "Unauthorized." });
      return;
    }
    const requestedLimit = Number(url.searchParams.get("limit") || 200);
    const limit = Number.isFinite(requestedLimit)
      ? Math.max(1, Math.min(1000, Math.trunc(requestedLimit)))
      : 200;
    const reports = await withBugReportsLock(() => readBugReports(limit));
    json(res, 200, {
      ok: true,
      count: reports.length,
      reports
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/bug-reports/action") {
    if (!BUG_REPORTS_TOKEN) {
      json(res, 503, { error: "Bug reports admin token is not configured." });
      return;
    }
    if (!isBugReportsAuthorized(req, url)) {
      json(res, 401, { error: "Unauthorized." });
      return;
    }
    try {
      const body = await readJsonBody(req, 16 * 1024);
      const id = trimTo(body?.id, 120);
      const action = trimTo(body?.action, 32).toLowerCase();
      if (!id) {
        json(res, 400, { error: "Missing report id." });
        return;
      }
      if (!["approve", "archive", "reopen", "remove"].includes(action)) {
        json(res, 400, { error: "Unsupported action." });
        return;
      }
      const result = await withBugReportsLock(() => {
        const rows = readBugReportsAll();
        const idx = rows.findIndex((row) => String(row?.id || "") === id);
        if (idx === -1) return { statusCode: 404, body: { error: "Report not found." } };

        if (action === "remove") {
          rows.splice(idx, 1);
        } else if (action === "approve") {
          rows[idx] = { ...rows[idx], status: "approved", updatedAt: new Date().toISOString() };
        } else if (action === "archive") {
          rows[idx] = { ...rows[idx], status: "archived", updatedAt: new Date().toISOString() };
        } else if (action === "reopen") {
          rows[idx] = { ...rows[idx], status: "open", updatedAt: new Date().toISOString() };
        }

        writeBugReportsAll(rows);
        return { statusCode: 200, body: { ok: true } };
      });
      json(res, result.statusCode, result.body);
      return;
    } catch (error) {
      const msg = String(error?.message || "");
      if (msg === "Payload too large." || msg === "Invalid JSON payload.") {
        json(res, 400, { error: msg });
        return;
      }
      json(res, 500, { error: "Failed to update bug report." });
      return;
    }
  }

  if (req.method === "POST" && url.pathname === "/api/upload-rationale") {
    if (!BLOCKFROST_IPFS_KEY) {
      json(res, 503, { error: "IPFS upload is not configured on this server." });
      return;
    }
    let body;
    try {
      body = await readJsonBody(req, 32 * 1024);
    } catch {
      json(res, 400, { error: "Invalid request body." });
      return;
    }
    const comment = String(body?.comment || "").trim();
    if (!comment) {
      json(res, 400, { error: "comment is required." });
      return;
    }
    const cip100 = {
      "@context": {
        "CIP100": "https://github.com/cardano-foundation/CIPs/blob/master/CIP-0100/README.md#",
        "hashAlgorithm": "CIP100:hashAlgorithm",
        "body": {
          "@id": "CIP100:body",
          "@context": {
            "references": {
              "@id": "CIP100:references",
              "@container": "@set",
              "@context": {
                "GovernanceMetadata": "CIP100:GovernanceMetadataReference",
                "Other": "CIP100:OtherReference",
                "label": "CIP100:reference-label",
                "uri": "CIP100:reference-uri",
                "referenceHash": {
                  "@id": "CIP100:referenceHash",
                  "@context": { "hashDigest": "CIP100:hashDigest", "hashAlgorithm": "CIP100:hashAlgorithm" }
                }
              }
            },
            "comment": "CIP100:comment",
            "externalUpdates": {
              "@id": "CIP100:externalUpdates",
              "@context": { "title": "CIP100:update-title", "uri": "CIP100:uri" }
            }
          }
        },
        "authors": {
          "@id": "CIP100:authors",
          "@container": "@set",
          "@context": {
            "name": "http://xmlns.com/foaf/0.1/name",
            "witness": {
              "@id": "CIP100:witness",
              "@context": {
                "witnessAlgorithm": "CIP100:witnessAlgorithm",
                "publicKey": "CIP100:publicKey",
                "signature": "CIP100:signature"
              }
            }
          }
        }
      },
      "authors": [],
      "body": { "comment": comment },
      "hashAlgorithm": "blake2b-256"
    };
    const jsonText = JSON.stringify(cip100, null, 2);
    const contentBytes = Buffer.from(jsonText, "utf8");
    const contentHash = blake2b256(contentBytes).toString("hex");

    try {
      const boundary = `----CivitasIPFS${Date.now()}`;
      const filename = `rationale-${Date.now()}.jsonld`;
      const preamble = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/ld+json\r\n\r\n`,
        "utf8"
      );
      const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
      const multipart = Buffer.concat([preamble, contentBytes, epilogue]);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);
      let ipfsRes;
      try {
        ipfsRes = await fetch("https://ipfs.blockfrost.io/api/v0/ipfs/add", {
          method: "POST",
          headers: {
            "project_id": BLOCKFROST_IPFS_KEY,
            "Content-Type": `multipart/form-data; boundary=${boundary}`
          },
          body: multipart,
          signal: controller.signal
        });
      } finally {
        clearTimeout(timer);
      }
      const ipfsBody = await ipfsRes.json();
      if (!ipfsRes.ok || !ipfsBody?.ipfs_hash) {
        json(res, 502, { error: "IPFS upload failed.", detail: ipfsBody });
        return;
      }
      json(res, 200, {
        ipfsUrl: `ipfs://${ipfsBody.ipfs_hash}`,
        contentHash
      });
    } catch (e) {
      json(res, 500, { error: "IPFS upload error.", detail: e?.message });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/backfill-epoch-snapshots") {
    const opsLimit = consumeRateLimit({
      scope: "ops",
      key: getClientIp(req),
      maxRequests: OPS_RATE_LIMIT_MAX,
      windowMs: OPS_RATE_LIMIT_WINDOW_MS
    });
    if (!enforceRateLimit(res, opsLimit, "Too many operations requests. Please wait before retrying.")) {
      return;
    }
    if (!OPERATIONS_API_TOKEN) {
      json(res, 503, { error: "Operations admin token is not configured." });
      return;
    }
    if (!isOperationsAuthorized(req, url)) {
      json(res, 401, { error: "Unauthorized." });
      return;
    }
    const force = String(url.searchParams.get("force") || "").toLowerCase() === "true";
    const epochDetect = detectLatestEpochFromSnapshot(snapshot);
    backfillEpochSnapshotsFromCurrent(force);
    json(res, 202, {
      accepted: true,
      force,
      epochStart: EPOCH_SNAPSHOT_START_EPOCH,
      ...epochDetect,
      backfill: epochBackfillState
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/sync-status") {
    json(res, 200, {
      ...syncState,
      drepRationaleWarm: drepRationaleWarmState,
      pendingSnapshotReady: Boolean(pendingSnapshot),
      pendingSnapshotBuiltAt
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/ops-metrics") {
    const opsLimit = consumeRateLimit({
      scope: "ops",
      key: getClientIp(req),
      maxRequests: OPS_RATE_LIMIT_MAX,
      windowMs: OPS_RATE_LIMIT_WINDOW_MS
    });
    if (!enforceRateLimit(res, opsLimit, "Too many operations requests. Please wait before retrying.")) {
      return;
    }
    if (!OPERATIONS_API_TOKEN) {
      json(res, 503, { error: "Operations admin token is not configured." });
      return;
    }
    if (!isOperationsAuthorized(req, url)) {
      json(res, 401, { error: "Unauthorized." });
      return;
    }
    json(res, 200, buildOpsMetricsPayload());
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/ops-metrics/reset") {
    const opsLimit = consumeRateLimit({
      scope: "ops",
      key: getClientIp(req),
      maxRequests: OPS_RATE_LIMIT_MAX,
      windowMs: OPS_RATE_LIMIT_WINDOW_MS
    });
    if (!enforceRateLimit(res, opsLimit, "Too many operations requests. Please wait before retrying.")) {
      return;
    }
    if (!OPERATIONS_API_TOKEN) {
      json(res, 503, { error: "Operations admin token is not configured." });
      return;
    }
    if (!isOperationsAuthorized(req, url)) {
      json(res, 401, { error: "Unauthorized." });
      return;
    }
    resetOpsMetrics();
    json(res, 200, { ok: true, resetAt: new Date().toISOString() });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/proposal-metadata") {
    const proposalId = String(url.searchParams.get("proposalId") || "").trim();
    if (!proposalId) {
      json(res, 400, { error: "Missing proposalId." });
      return;
    }
    if (!BLOCKFROST_API_KEY) {
      json(res, 500, { error: "Missing BLOCKFROST_API_KEY." });
      return;
    }
    const PROPOSAL_METADATA_CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
    const cached = proposalMetadataCache.get(proposalId);
    if (cached && (Date.now() - Number(cached.cachedAt || 0)) < PROPOSAL_METADATA_CACHE_TTL_MS) {
      json(res, 200, cached.payload);
      return;
    }
    try {
      const [rawMetadata, rawDetail] = await Promise.all([
        blockfrostGet(`/governance/proposals/${encodeURIComponent(proposalId)}/metadata`),
        blockfrostGet(`/governance/proposals/${encodeURIComponent(proposalId)}`).catch(() => null),
      ]);
      const metadata = await enrichProposalMetadataWithIpfsFallback(rawMetadata);

      // Blockfrost's governance proposals endpoint has no submitted epoch field.
      // Derive it from the transaction's block_time using the Shelley epoch formula.
      let submittedEpoch = null;
      const txHash = rawDetail?.tx_hash ?? null;
      if (txHash) {
        const txInfo = await blockfrostGet(`/txs/${txHash}`).catch(() => null);
        const blockTime = Number(txInfo?.block_time || 0);
        if (blockTime > 0) {
          const SHELLEY_EPOCH_208_START = 1596059091;
          const EPOCH_SECONDS = 5 * 24 * 60 * 60;
          submittedEpoch = 208 + Math.floor((blockTime - SHELLEY_EPOCH_208_START) / EPOCH_SECONDS);
        }
      }

      const payload = {
        ok: true,
        proposalId,
        json_metadata: metadata?.json_metadata || null,
        url: metadata?.url || "",
        hash: metadata?.hash || "",
        hashMismatch: metadata?.hashMismatch || false,
        submittedEpoch,
        expirationEpoch: rawDetail?.expiration ?? null,
        enactedEpoch: rawDetail?.enacted_epoch ?? null,
        ratifiedEpoch: rawDetail?.ratified_epoch ?? null,
        droppedEpoch: rawDetail?.dropped_epoch ?? null,
        expiredEpoch: rawDetail?.expired_epoch ?? null,
        txHash,
        governanceType: rawDetail?.governance_type ?? null,
      };
      // Shadow-mode metadata verification (no-op unless GOV_META_VERIFY_SHADOW=1)
      const proposalVerification = await shadowVerifyGovMetadata(payload.url, payload.hash, `proposal ${proposalId}`);
      if (proposalVerification) payload.metadataVerification = proposalVerification;
      proposalMetadataCache.set(proposalId, { payload, cachedAt: Date.now() });
      json(res, 200, payload);
      return;
    } catch (error) {
      json(res, 500, { error: error.message || "Failed to fetch proposal metadata." });
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/api/guardrails/latest") {
    const requestedNetwork = String(url.searchParams.get("network") || "mainnet").trim().toLowerCase();
    const supportedNetworks = new Set(["mainnet", "preview", "preprod", "testnet"]);
    if (!supportedNetworks.has(requestedNetwork)) {
      json(res, 400, { error: "Invalid network. Use mainnet, preview, preprod, or testnet." });
      return;
    }
    if (!BLOCKFROST_API_KEY) {
      json(res, 500, { error: "Missing BLOCKFROST_API_KEY." });
      return;
    }
    const configuredNetwork = detectBlockfrostNetworkFromBaseUrl();
    if (configuredNetwork !== "unknown" && configuredNetwork !== requestedNetwork) {
      json(res, 400, {
        error: `Server is configured for ${configuredNetwork}; requested ${requestedNetwork}.`,
        configuredNetwork,
        requestedNetwork
      });
      return;
    }
    try {
      const cacheKey = requestedNetwork;
      const cached = guardrailsLatestCache.get(cacheKey);
      if (cached && (Date.now() - Number(cached.cachedAt || 0)) < GUARDRAILS_CACHE_TTL_MS) {
        json(res, 200, cached.payload);
        return;
      }

      // Primary: query the ledger directly via Ogmios — this is always authoritative.
      // On preview/preprod, the genesis constitution has no on-chain NewConstitutionAction,
      // so proposal scanning would return the wrong (un-enacted) hash.
      const ogmiosScriptHash = await fetchActiveConstitutionScriptHash();
      const presetRefRaw = GUARDRAILS_REFERENCE_PRESETS?.[requestedNetwork];

      // Fast path: if Ogmios gives us the active hash, return immediately without
      // scanning many governance proposals from Blockfrost.
      if (ogmiosScriptHash) {
        const presetReference = presetRefRaw && typeof presetRefRaw === "object" ? {
          txHash: String(presetRefRaw.txHash || "").trim(),
          txIndex: Number(presetRefRaw.txIndex ?? 0),
          scriptSize: String(presetRefRaw.scriptSize || "").trim(),
          scriptHash: String(presetRefRaw.scriptHash || ogmiosScriptHash).trim().toLowerCase(),
          version: String(presetRefRaw.version || "V3").trim()
        } : null;
        const payload = {
          ok: true,
          network: requestedNetwork,
          source: {
            blockfrostBaseUrl: BLOCKFROST_BASE_URL,
            koiosBaseUrl: KOIOS_BASE_URL
          },
          sourceActionType: "ogmios_ledger_state",
          latestEnactedConstitutionAction: null,
          latestEnactedTreasuryWithdrawal: null,
          policyHash: ogmiosScriptHash,
          koiosCrossCheck: {
            policyHash: ogmiosScriptHash,
            match: true
          },
          referencePreset: presetReference,
          note: presetReference
            ? "Reference script preset found for this network."
            : "No reference script preset configured. Set GUARDRAILS_REFERENCE_PRESETS_JSON to auto-fill reference fields."
        };
        guardrailsLatestCache.set(cacheKey, { cachedAt: Date.now(), payload });
        json(res, 200, payload);
        return;
      }

      // Slow fallback: only run proposal scans when Ogmios is unavailable.
      const latestConstitution = await findLatestEnactedConstitutionGuardrails();
      const latestTreasury = await findLatestEnactedTreasuryGuardrails();
      const latest = latestConstitution || latestTreasury;
      const authorativePolicyHash = latest?.policyHash || null;

      if (!authorativePolicyHash) {
        json(res, 404, { error: "Could not determine active guardrails policy hash from ledger or governance proposals." });
        return;
      }

      const koiosPolicyHash = latestConstitution ? "" : await findKoiosTreasuryPolicyHash(latest?.proposalId);
      const koiosMatch = koiosPolicyHash ? koiosPolicyHash === latest?.policyHash : null;
      const presetReference = presetRefRaw && typeof presetRefRaw === "object" ? {
        txHash: String(presetRefRaw.txHash || "").trim(),
        txIndex: Number(presetRefRaw.txIndex ?? 0),
        scriptSize: String(presetRefRaw.scriptSize || "").trim(),
        scriptHash: String(presetRefRaw.scriptHash || authorativePolicyHash).trim().toLowerCase(),
        version: String(presetRefRaw.version || "V3").trim()
      } : null;

      const payload = {
        ok: true,
        network: requestedNetwork,
        source: {
          blockfrostBaseUrl: BLOCKFROST_BASE_URL,
          koiosBaseUrl: KOIOS_BASE_URL
        },
        sourceActionType: latestConstitution ? "new_constitution" : "treasury_withdrawals",
        latestEnactedConstitutionAction: latestConstitution,
        latestEnactedTreasuryWithdrawal: latestTreasury,
        policyHash: authorativePolicyHash,
        koiosCrossCheck: {
          policyHash: koiosPolicyHash || null,
          match: koiosMatch
        },
        referencePreset: presetReference,
        note: presetReference
          ? "Reference script preset found for this network."
          : "No reference script preset configured. Set GUARDRAILS_REFERENCE_PRESETS_JSON to auto-fill reference fields."
      };
      guardrailsLatestCache.set(cacheKey, { cachedAt: Date.now(), payload });
      json(res, 200, payload);
      return;
    } catch (error) {
      json(res, 500, { error: error.message || "Failed to fetch latest guardrails policy." });
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/api/scripts/cbor") {
    const scriptHash = String(url.searchParams.get("hash") || "").trim().toLowerCase();
    if (!/^[0-9a-f]{56}$/.test(scriptHash)) {
      json(res, 400, { error: "Invalid script hash. Expected 56-char hex." });
      return;
    }
    if (!BLOCKFROST_API_KEY) {
      json(res, 500, { error: "Missing BLOCKFROST_API_KEY." });
      return;
    }
    try {
      const summary = await blockfrostGet(`/scripts/${encodeURIComponent(scriptHash)}`).catch(() => null);
      const cborRow = await blockfrostGet(`/scripts/${encodeURIComponent(scriptHash)}/cbor`).catch((err) => {
        const msg = String(err?.message || "");
        if (msg.includes("404")) {
          json(res, 404, { error: `Script not found in Blockfrost for hash ${scriptHash}. It may not be indexed on this network.` });
        } else {
          json(res, 500, { error: msg || "Failed to fetch script CBOR." });
        }
        return null;
      });
      if (cborRow === null) return;
      const cbor = String(cborRow?.cbor || "").trim();
      if (!cbor) {
        json(res, 404, { error: "Script CBOR not found for this script hash." });
        return;
      }
      const rawType = String(summary?.type || "").toLowerCase();
      let version = "";
      if (rawType.includes("v1")) version = "V1";
      else if (rawType.includes("v2")) version = "V2";
      else if (rawType.includes("v3")) version = "V3";
      json(res, 200, {
        ok: true,
        hash: scriptHash,
        type: summary?.type || "",
        version,
        serialisedSize: summary?.serialised_size ?? null,
        cbor
      });
      return;
    } catch (error) {
      json(res, 500, { error: error.message || "Failed to fetch script CBOR." });
      return;
    }
  }

  // POST /api/evaluate  — evaluates a tx via Koios/Ogmios without submitting it.
  // Body JSON: { txCbor: "<hex>" }
  // Uses Ogmios evaluateTransaction which has full Conway-era governance support.
  if (req.method === "POST" && url.pathname === "/api/evaluate") {
    let body;
    try {
      const raw = await new Promise((resolve, reject) => {
        let data = "";
        req.on("data", chunk => { data += chunk; });
        req.on("end", () => resolve(data));
        req.on("error", reject);
      });
      body = JSON.parse(raw);
    } catch {
      json(res, 400, { error: "Invalid JSON body." });
      return;
    }
    const txCborHex = String(body?.txCbor || "").trim();
    if (!txCborHex || !/^[0-9a-fA-F]+$/.test(txCborHex)) {
      json(res, 400, { error: "Missing or invalid txCbor (expected hex string)." });
      return;
    }
    try {
      // Use Koios Ogmios proxy — full Conway/Plutus V3 support
      const ogmiosUrl = `${KOIOS_BASE_URL}/ogmios`;
      const headers = { "Content-Type": "application/json" };
      if (KOIOS_API_KEY) headers.Authorization = `Bearer ${KOIOS_API_KEY}`;
      const ogmiosBody = JSON.stringify({
        jsonrpc: "2.0",
        method: "evaluateTransaction",
        params: { transaction: { cbor: txCborHex } }
      });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      let ogmiosRes;
      try {
        ogmiosRes = await fetch(ogmiosUrl, { method: "POST", headers, body: ogmiosBody, signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
      const ogmiosText = await ogmiosRes.text();
      let ogmiosData;
      try { ogmiosData = JSON.parse(ogmiosText); } catch { ogmiosData = { raw: ogmiosText }; }
      // Ogmios returns result.EvaluationResult on success, result.EvaluationFailure on script failure
      const isFailure = ogmiosData?.result?.EvaluationFailure !== undefined;
      const isSuccess = ogmiosData?.result?.EvaluationResult !== undefined;
      json(res, ogmiosRes.ok && !isFailure ? 200 : 400, {
        ok: ogmiosRes.ok && !isFailure,
        isSuccess,
        isFailure,
        evaluation: ogmiosData
      });
      return;
    } catch (error) {
      json(res, 500, { error: error.message || "Evaluation request failed." });
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/api/proposal-voting-summary") {
    const proposalId = String(url.searchParams.get("proposalId") || "").trim();
    if (!proposalId) {
      json(res, 400, { error: "Missing proposalId." });
      return;
    }
    const nowMs = Date.now();
    const cachedSummary = proposalVotingSummaryCache.get(proposalId);
    if (cachedSummary && (nowMs - cachedSummary.cachedAt) < PROPOSAL_VOTING_SUMMARY_TTL_MS) {
      json(res, 200, cachedSummary.data);
      return;
    }
    try {
      const byId = await fetchKoiosVotingSummariesByProposalIds([proposalId]);
      const summary = byId.get(proposalId) || null;
      const nomosModel = buildNomosModelFromKoiosSummary(summary);
      const data = { ok: true, proposalId, hasSummary: Boolean(summary), koiosVotingSummary: summary, nomosModel };
      proposalVotingSummaryCache.set(proposalId, { data, cachedAt: nowMs });
      json(res, 200, data);
      return;
    } catch (error) {
      json(res, 500, { error: error.message || "Failed to fetch proposal voting summary." });
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/api/vote-rationale") {
    const rationaleUrl = String(url.searchParams.get("url") || "").trim();
    const proposalId = String(url.searchParams.get("proposalId") || "").trim();
    const voterId = String(url.searchParams.get("voterId") || "").trim();
    const voterRole = String(url.searchParams.get("voterRole") || "").trim().toLowerCase();
    const voteTxHashParam = String(url.searchParams.get("voteTxHash") || "").trim().toLowerCase();
    const cacheKey = `${voterRole}|${proposalId}|${voterId}|${voteTxHashParam}|${rationaleUrl}`;
    const cachedResult = voteRationaleResultCache.get(cacheKey);
    if (cachedResult && typeof cachedResult === "object") {
      json(res, 200, cachedResult);
      return;
    }
    if (!GOV_META_VERIFY_SHADOW && voterRole === "drep" && proposalId && voterId) {
      const fastKey = `${proposalId}|${String(voterId || "").trim().toLowerCase()}`;
      const fast = drepRationaleByProposalVoter.get(fastKey);
      const fastText = fast && typeof fast === "object"
        ? cleanPlainText(String(fast.rationaleText || "").trim())
        : "";
      if (fastText) {
        const payload = {
          ok: true,
          url: String(fast.rationaleUrl || ""),
          rationaleText: fastText,
          rationaleSections: [],
          found: true
        };
        voteRationaleResultCache.set(cacheKey, payload);
        json(res, 200, payload);
        return;
      }
    }

    let resolvedUrl = rationaleUrl;
    let resolvedHash = "";
    try {
      let rationaleText = "";
      let rationaleSections = [];
      let authorImageUrl = "";
      let latestVoteTxHash = voteTxHashParam;
      if (!rationaleUrl && !rationaleText && latestVoteTxHash) {
        const cachedTx = voteTxRationaleCache[latestVoteTxHash];
        if (cachedTx && typeof cachedTx === "object") {
          if (!resolvedUrl) resolvedUrl = String(cachedTx.rationaleUrl || "").trim();
          if (!rationaleText && typeof cachedTx.rationaleText === "string" && cachedTx.rationaleText.trim()) {
            rationaleText = cleanPlainText(cachedTx.rationaleText);
          }
          if (rationaleSections.length === 0 && Array.isArray(cachedTx.rationaleSections)) {
            rationaleSections = cachedTx.rationaleSections
              .map((section) => ({
                title: String(section?.title || "").trim(),
                text: String(section?.text || "").trim()
              }))
              .filter((section) => section.title && section.text);
          }
        }
      }
      if (!rationaleText && DREP_RATIONALE_USE_CGOV_FALLBACK && voterRole === "drep" && proposalId && voterId) {
        const fastKey = `${proposalId}|${String(voterId || "").trim().toLowerCase()}`;
        const fast = drepRationaleByProposalVoter.get(fastKey);
        if (fast && typeof fast === "object") {
          if (!resolvedUrl) resolvedUrl = String(fast.rationaleUrl || "").trim();
          const fastText = cleanPlainText(String(fast.rationaleText || "").trim());
          if (fastText) rationaleText = fastText;
        }
        if (!rationaleText) {
          const proposal = snapshot?.proposalInfo?.[proposalId] || null;
          const proposalTxHash = String(proposal?.txHash || "").trim().toLowerCase();
          const proposalCertIndex = Number(proposal?.certIndex);
          if (proposalTxHash && Number.isInteger(proposalCertIndex) && proposalCertIndex >= 0) {
            const drepLookup = await fetchCgovDrepVoteRationaleLookupForProposal(proposalTxHash, proposalCertIndex).catch(() => null);
            const drepVote = lookupCgovDrepVoteRationale(drepLookup, voterId, latestVoteTxHash);
            if (drepVote && typeof drepVote === "object") {
              if (!resolvedUrl) resolvedUrl = String(drepVote.rationaleUrl || "").trim();
              const directText = cleanPlainText(String(drepVote.rationaleText || "").trim());
              if (directText) rationaleText = directText;
              drepRationaleByProposalVoter.set(fastKey, {
                hasRationale: Boolean(resolvedUrl || directText),
                rationaleUrl: String(drepVote.rationaleUrl || "").trim(),
                rationaleText: directText
              });
            }
          }
        }
      }
      if ((!resolvedUrl || !rationaleText) && proposalId && voterId) {
        const koiosRole =
          voterRole === "constitutional_committee"
            ? "ConstitutionalCommittee"
            : voterRole === "drep"
              ? "DRep"
              : voterRole === "stake_pool" || voterRole === "spo"
                ? "SPO"
                : "";
        const filters = [
          `voter_id=eq.${encodeURIComponent(voterId)}`,
          `proposal_id=eq.${encodeURIComponent(proposalId)}`,
          "order=block_time.desc",
          "limit=1"
        ];
        if (koiosRole) filters.unshift(`voter_role=eq.${encodeURIComponent(koiosRole)}`);
        const rows = await koiosGet(`/vote_list?${filters.join("&")}`).catch(() => []);
        let row = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
        if ((!row || typeof row !== "object") && voterRole === "drep" && proposalId && voterId) {
          const broadRows = await koiosGet(
            `/vote_list?proposal_id=eq.${encodeURIComponent(proposalId)}` +
            `&voter_role=eq.${encodeURIComponent("DRep")}&order=block_time.desc&limit=1000`
          ).catch(() => []);
          const bech32Hex = bech32IdToHex(voterId);
          const keyHashes = new Set(
            [String(voterId || "").trim().toLowerCase(), String(bech32Hex || "").trim().toLowerCase()]
              .filter(Boolean)
              .flatMap((id) => {
                const out = [id];
                if (id.length === 58 && (id.startsWith("02") || id.startsWith("03"))) out.push(id.slice(2));
                return out;
              })
          );
          row = (Array.isArray(broadRows) ? broadRows : []).find((candidate) => {
            const ids = [
              String(candidate?.voter_id || "").trim().toLowerCase(),
              String(candidate?.voter || "").trim().toLowerCase(),
              String(candidate?.drep_id || "").trim().toLowerCase()
            ].filter(Boolean);
            return ids.some((id) => keyHashes.has(id));
          }) || null;
        }
        if (row && typeof row === "object") {
          latestVoteTxHash = String(row.tx_hash || row.txHash || "").trim().toLowerCase();
          resolvedUrl =
            String(row.meta_url || row.anchor_url || row.metadata_url || row.url || "").trim() || resolvedUrl;
          resolvedHash = String(row.meta_hash || row.anchor_hash || "").trim() || resolvedHash;
          let metaPayload = null;
          if (row.meta_json && typeof row.meta_json === "object") {
            metaPayload = row.meta_json;
          } else if (typeof row.meta_json === "string" && row.meta_json.trim()) {
            try {
              const parsed = JSON.parse(row.meta_json);
              if (parsed && typeof parsed === "object") metaPayload = parsed;
            } catch {
              metaPayload = null;
            }
          }
          if (metaPayload) {
            rationaleSections = extractRationaleSections(metaPayload);
            rationaleText = pickRationaleText(metaPayload);
            if (!authorImageUrl) authorImageUrl = extractAuthorImageUrl(metaPayload);
          }
          if (!rationaleText && typeof row.rationale === "string" && row.rationale.trim()) {
            rationaleText = cleanPlainText(row.rationale);
          }
        }
        if (!rationaleText && DREP_RATIONALE_USE_CGOV_FALLBACK && voterRole === "drep" && proposalId) {
          const proposal = snapshot?.proposalInfo?.[proposalId] || null;
          const proposalTxHash = String(proposal?.txHash || "").trim().toLowerCase();
          const proposalCertIndex = Number(proposal?.certIndex);
          if (proposalTxHash && Number.isInteger(proposalCertIndex) && proposalCertIndex >= 0) {
            const drepLookup = await fetchCgovDrepVoteRationaleLookupForProposal(proposalTxHash, proposalCertIndex).catch(() => null);
            const drepVote = lookupCgovDrepVoteRationale(drepLookup, voterId, latestVoteTxHash);
            if (drepVote && typeof drepVote === "object") {
              if (!resolvedUrl) resolvedUrl = String(drepVote.rationaleUrl || "").trim();
              const directText = cleanPlainText(String(drepVote.rationaleText || "").trim());
              if (directText) rationaleText = directText;
            }
          }
        }
      }
      if (!rationaleText) {
        if (DREP_RATIONALE_USE_CGOV_FALLBACK && voterRole === "drep" && proposalId && voterId) {
          const proposal = snapshot?.proposalInfo?.[proposalId] || null;
          const proposalTxHash = String(proposal?.txHash || "").trim().toLowerCase();
          const proposalCertIndex = Number(proposal?.certIndex);
          if (proposalTxHash && Number.isInteger(proposalCertIndex) && proposalCertIndex >= 0) {
            const cgovKey = `${proposalTxHash}:${proposalCertIndex}`;
            const cgovUrl = `${CGOV_PROPOSAL_API_BASE}/${encodeURIComponent(cgovKey)}`;
            let cgovPayload = null;
            try {
              const cgovResp = await fetch(cgovUrl);
              if (cgovResp.ok) {
                const cgovRaw = await cgovResp.text();
                try {
                  const parsed = JSON.parse(cgovRaw);
                  if (parsed && typeof parsed === "object") cgovPayload = parsed;
                } catch {
                  cgovPayload = null;
                }
              }
            } catch {
              cgovPayload = null;
            }
            const cgovVotes = Array.isArray(cgovPayload?.votes) ? cgovPayload.votes : [];
            const wantedVoter = String(voterId || "").trim().toLowerCase();
            const matched = cgovVotes.find((vote) => {
              const vt = String(vote?.voterType || "").trim().toLowerCase();
              const id = String(vote?.voterId || "").trim().toLowerCase();
              return vt === "drep" && id === wantedVoter;
            });
            if (matched && typeof matched === "object") {
              if (!resolvedUrl) resolvedUrl = String(matched.anchorUrl || "").trim();
              const rationaleRaw = String(matched.rationale || "").trim();
              let directText = cleanPlainText(rationaleRaw);
              if (rationaleRaw.startsWith("{") || rationaleRaw.startsWith("[")) {
                try {
                  const parsed = JSON.parse(rationaleRaw);
                  const parsedText = pickRationaleText(parsed);
                  if (parsedText) {
                    directText = parsedText;
                    if (rationaleSections.length === 0) rationaleSections = extractRationaleSections(parsed);
                  }
                } catch {
                  // Keep plain-text fallback.
                }
              }
              if (directText) rationaleText = directText;
            }
          }
        }
      }
      if (!rationaleText || !authorImageUrl) {
        const resolved = await resolveVoteRationaleData(resolvedUrl);
        if (!rationaleText) {
          rationaleText = resolved.text;
          if (rationaleSections.length === 0) rationaleSections = resolved.sections || [];
        }
        if (!authorImageUrl) authorImageUrl = resolved.authorImageUrl || "";
      }
      const payload = {
        ok: true,
        url: resolvedUrl || "",
        rationaleText: rationaleText || "",
        rationaleSections,
        authorImageUrl: authorImageUrl || "",
        found: Boolean(rationaleText)
      };
      if (!proposalId && latestVoteTxHash && (payload.found || payload.url)) {
        voteTxRationaleCache[latestVoteTxHash] = {
          ...(voteTxRationaleCache[latestVoteTxHash] && typeof voteTxRationaleCache[latestVoteTxHash] === "object"
            ? voteTxRationaleCache[latestVoteTxHash]
            : {}),
          hasRationale: Boolean(payload.found || payload.url),
          rationaleUrl: String(payload.url || ""),
          rationaleText: String(payload.rationaleText || ""),
          rationaleSections: Array.isArray(payload.rationaleSections) ? payload.rationaleSections : [],
          fetchedAt: Date.now()
        };
        saveVoteTxRationaleCache();
      }
      // Shadow-mode rationale verification (no-op unless GOV_META_VERIFY_SHADOW=1;
      // requires the on-chain anchor hash, available via the Koios vote lookup).
      if (GOV_META_VERIFY_SHADOW && resolvedUrl && !resolvedHash && proposalId && voterId) {
        const koiosRole = voterRole === "constitutional_committee" ? "ConstitutionalCommittee"
          : voterRole === "drep" ? "DRep"
          : (voterRole === "stake_pool" || voterRole === "spo") ? "SPO" : "";
        const filters = [
          `voter_id=eq.${encodeURIComponent(voterId)}`,
          `proposal_id=eq.${encodeURIComponent(proposalId)}`,
          "order=block_time.desc", "limit=1",
        ];
        if (koiosRole) filters.unshift(`voter_role=eq.${encodeURIComponent(koiosRole)}`);
        const rows = await koiosGet(`/vote_list?${filters.join("&")}`).catch(() => []);
        const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
        if (row) resolvedHash = String(row.meta_hash || row.anchor_hash || "").trim();
      }
      if (resolvedUrl && resolvedHash) {
        const rv = await shadowVerifyGovMetadata(resolvedUrl, resolvedHash, `vote ${voterRole}/${proposalId.slice(0, 12)}`);
        if (rv) payload.metadataVerification = rv;
      }
      voteRationaleResultCache.set(cacheKey, payload);
      json(res, 200, payload);
      return;
    } catch (error) {
      json(res, 500, { error: error.message || "Failed to resolve vote rationale." });
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/api/export-snapshot") {
    const picked = pickBestSnapshotForApi(snapshot);
    if (!snapshotIsComplete(picked)) {
      json(res, 503, { error: "Snapshot not ready — sync still in progress." });
      return;
    }
    if (committeeRoster.at === 0) await refreshCommitteeRoster();
    const served = {
      ...picked,
      committeeMembers: normalizeCommitteeMembersForApi(picked?.committeeMembers || [], picked?.latestEpoch, picked?.proposalInfo),
    };
    const body = JSON.stringify(served);
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store"
    });
    res.end(body);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/sync-now") {
    const opsLimit = consumeRateLimit({
      scope: "ops",
      key: getClientIp(req),
      maxRequests: OPS_RATE_LIMIT_MAX,
      windowMs: OPS_RATE_LIMIT_WINDOW_MS
    });
    if (!enforceRateLimit(res, opsLimit, "Too many operations requests. Please wait before retrying.")) {
      return;
    }
    if (!OPERATIONS_API_TOKEN) {
      json(res, 503, { error: "Operations admin token is not configured." });
      return;
    }
    if (!isOperationsAuthorized(req, url)) {
      json(res, 401, { error: "Unauthorized." });
      return;
    }
    const promotePending = String(url.searchParams.get("promotePending") || "").toLowerCase() === "true";
    const forceFull = String(url.searchParams.get("forceFull") || "").toLowerCase() === "true";
    if (promotePending) {
      promotePendingSnapshot();
    }
    runSync({ forceFull });
    json(res, 202, {
      accepted: true,
      syncing: syncState.syncing,
      pendingSnapshotReady: Boolean(pendingSnapshot),
      pendingSnapshotBuiltAt
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/proposal-vote-rationales") {
    const proposalId = String(url.searchParams.get("proposalId") || "").trim();
    if (!proposalId) {
      json(res, 400, { error: "Missing proposalId." });
      return;
    }
    try {
      const includeDebug = String(url.searchParams.get("debug") || "").toLowerCase() === "true";
      const debug = includeDebug ? {} : null;
      const byTx = await fetchCgovVoteRationaleSignalsByTx(proposalId, debug);
      const hasCgovRationaleSignal = Array.from(byTx.values()).some((signal) =>
        Boolean(signal?.hasRationale || signal?.rationaleUrl || signal?.rationaleHash));
      if (!hasCgovRationaleSignal) {
        const blockfrostByTx = await fetchBlockfrostVoteRationaleSignalsByTx(proposalId, debug);
        for (const [tx, signal] of blockfrostByTx.entries()) {
          if (!byTx.has(tx) || (!byTx.get(tx)?.rationaleUrl && signal?.rationaleUrl)) {
            byTx.set(tx, signal);
          }
        }
      }
      const hasBlockfrostRationaleSignal = Array.from(byTx.values()).some((signal) =>
        Boolean(signal?.hasRationale || signal?.rationaleUrl || signal?.rationaleHash));
      if (!hasBlockfrostRationaleSignal) {
        const koiosByTx = await fetchKoiosVoteRationaleSignalsByTx(proposalId, debug);
        for (const [tx, signal] of koiosByTx.entries()) {
          if (!byTx.has(tx) || (!byTx.get(tx)?.rationaleUrl && signal?.rationaleUrl)) {
            byTx.set(tx, signal);
          }
        }
      }
      const votes = Array.from(byTx.entries())
        .filter(([, signal]) => signal && (signal.hasRationale || signal.rationaleUrl || signal.rationaleHash))
        .map(([voteTxHash, signal]) => ({
          voteTxHash,
          hasRationale: Boolean(signal.hasRationale || signal.rationaleUrl || signal.rationaleHash),
          rationaleUrl: String(signal.rationaleUrl || ""),
          rationaleHash: String(signal.rationaleHash || "")
        }));
      json(res, 200, { ok: true, proposalId, count: votes.length, votes, ...(includeDebug ? { debug } : {}) });
      return;
    } catch (error) {
      json(res, 500, { error: error.message || "Failed to fetch proposal vote rationales." });
      return;
    }
  }

  if (req.method === "POST" && url.pathname === "/api/warm-rationales") {
    const opsLimit = consumeRateLimit({
      scope: "ops",
      key: getClientIp(req),
      maxRequests: OPS_RATE_LIMIT_MAX,
      windowMs: OPS_RATE_LIMIT_WINDOW_MS
    });
    if (!enforceRateLimit(res, opsLimit, "Too many operations requests. Please wait before retrying.")) {
      return;
    }
    if (!OPERATIONS_API_TOKEN) {
      json(res, 503, { error: "Operations admin token is not configured." });
      return;
    }
    if (!isOperationsAuthorized(req, url)) {
      json(res, 401, { error: "Unauthorized." });
      return;
    }
    const wait = String(url.searchParams.get("wait") || "").toLowerCase() === "true";
    if (wait) {
      await warmDrepRationaleCacheFromSnapshot(snapshot);
    } else {
      warmDrepRationaleCacheFromSnapshot(snapshot).catch(() => null);
    }
    json(res, 202, {
      accepted: true,
      wait,
      drepRationaleWarm: drepRationaleWarmState
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/promote-pending-snapshot") {
    const opsLimit = consumeRateLimit({
      scope: "ops",
      key: getClientIp(req),
      maxRequests: OPS_RATE_LIMIT_MAX,
      windowMs: OPS_RATE_LIMIT_WINDOW_MS
    });
    if (!enforceRateLimit(res, opsLimit, "Too many operations requests. Please wait before retrying.")) {
      return;
    }
    if (!OPERATIONS_API_TOKEN) {
      json(res, 503, { error: "Operations admin token is not configured." });
      return;
    }
    if (!isOperationsAuthorized(req, url)) {
      json(res, 401, { error: "Unauthorized." });
      return;
    }
    const before = Boolean(pendingSnapshot);
    promotePendingSnapshot();
    json(res, 200, {
      accepted: true,
      promoted: before && !pendingSnapshot,
      pendingSnapshotReady: Boolean(pendingSnapshot),
      pendingSnapshotBuiltAt
    });
    return;
  }

  // ── SSE: live snapshot-updated events ────────────────────────────────────
  if (req.method === "GET" && url.pathname === "/api/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    });
    res.write(": connected\n\n");
    const heartbeat = setInterval(() => {
      try { res.write(": heartbeat\n\n"); }
      catch { clearInterval(heartbeat); sseClients.delete(res); }
    }, 25_000);
    sseClients.add(res);
    req.on("close", () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
    return;
  }

  // ── Treasury Explorer: single project detail (milestones + events + utxos) ──
  if (req.method === "GET" && url.pathname === "/api/treasury-admin/project") {
    const projectId = String(url.searchParams.get("id") || "").trim();
    if (!projectId) { json(res, 400, { error: "Missing project id." }); return; }
    const CACHE_KEY = "_treasuryAdminProjectCache_v1";
    const TTL_MS = 5 * 60 * 1000;
    if (!global[CACHE_KEY]) global[CACHE_KEY] = {};
    const hit = global[CACHE_KEY][projectId];
    if (hit && Date.now() - hit.fetchedAt < TTL_MS) {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" });
      res.end(JSON.stringify(hit.data));
      return;
    }
    try {
      const enc = encodeURIComponent(projectId);
      const [detailResp, msResp, evResp, utxoResp] = await Promise.all([
        treasuryAdminGet(`/api/v1/projects/${enc}`),
        treasuryAdminGet(`/api/v1/projects/${enc}/milestones?limit=100`),
        treasuryAdminGet(`/api/v1/projects/${enc}/events?limit=100`),
        treasuryAdminGet(`/api/v1/projects/${enc}/utxos?limit=100`),
      ]);
      const d = detailResp?.data || detailResp;
      if (!d || !d.project_id) {
        if (hit) { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ...hit.data, stale: true })); return; }
        json(res, 404, { available: false, error: "Project not found or upstream unavailable." });
        return;
      }
      const f = d.financials || {};
      const msList = (msResp?.data || []).map((m) => ({
        milestoneId: String(m.milestone_id || ""),
        order: Number(m.milestone_order || 0),
        label: String(m.label || "").trim(),
        description: String(m.description || "").trim(),
        acceptanceCriteria: String(m.acceptance_criteria || "").trim(),
        amountAda: adaFromLovelace(m.amount_lovelace),
        timeLimitIso: m.time_limit ? new Date(Number(m.time_limit)).toISOString() : null,
        withdrawn: !!m.withdrawn,
        evidenceProvided: !!m.evidence_provided,
        paused: !!m.paused,
        archived: !!m.archived,
        completion: m.completion ? {
          txHash: String(m.completion.tx_hash || ""),
          timeIso: m.completion.time?.iso || null,
          description: String(m.completion.description || "").trim(),
          evidence: (m.completion.evidence || []).map((ev) => ({
            label: String(ev.label || "").trim(),
            url: joinAnchorUrl(ev.anchorUrl),
          })),
        } : null,
        withdrawal: m.withdrawal ? {
          txHash: String(m.withdrawal.tx_hash || ""),
          timeIso: m.withdrawal.time?.iso || null,
          amountAda: adaFromLovelace(m.withdrawal.amount_lovelace),
        } : null,
        pauseHistory: Array.isArray(m.pause_history) ? m.pause_history.length : 0,
      })).sort((a, b) => a.order - b.order);

      const events = (evResp?.data || []).map((e) => ({
        type: String(e.event_type || "").toLowerCase(),
        amountAda: e.amount_lovelace ? adaFromLovelace(e.amount_lovelace) : null,
        dateIso: e.block_time?.iso || null,
        blockNumber: e.block_number || null,
        reason: String(e.reason || "").trim(),
        milestone: String(e.milestone?.label || e.milestone?.milestone_id || "").trim().replace(/\s+/g, " "),
        txHash: String(e.tx_hash || ""),
      }));

      const utxos = (utxoResp?.data || []).map((u) => ({
        txHash: String(u.tx_hash || u.txHash || ""),
        outputIndex: u.output_index ?? u.outputIndex ?? null,
        amountAda: adaFromLovelace(u.amount_lovelace || u.value_lovelace),
      }));

      const data = {
        available: true,
        fetchedAt: Date.now(),
        projectId: String(d.project_id || ""),
        name: String(d.project_name || "").trim(),
        description: String(d.description || "").trim(),
        status: String(d.status || "unknown").toLowerCase(),
        vendorAddress: String(d.vendor_address || ""),
        contractAddress: String(d.contract_address || ""),
        fundTxHash: String(d.fund_tx_hash || ""),
        fundedIso: d.fund_time?.iso || null,
        lastActivityIso: d.last_event_time?.iso || null,
        eventCount: Number(d.event_count || 0),
        allocatedAda: adaFromLovelace(f.total_allocated_lovelace),
        withdrawnAda: adaFromLovelace(f.total_withdrawn_lovelace),
        balanceAda: adaFromLovelace(f.current_balance_lovelace),
        drawdownPct: Number(f.total_allocated_lovelace) > 0
          ? Math.min(100, Math.round((Number(f.total_withdrawn_lovelace) / Number(f.total_allocated_lovelace)) * 100)) : 0,
        milestones: msList,
        events,
        utxos,
      };
      global[CACHE_KEY][projectId] = { data, fetchedAt: Date.now() };
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" });
      res.end(JSON.stringify(data));
    } catch (e) {
      if (hit) { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ...hit.data, stale: true })); return; }
      console.error("[/api/treasury-admin/project]", e?.message || e);
      json(res, 200, { available: false, error: e?.message || "Failed to load project." });
    }
    return;
  }

  // ── Treasury Explorer: paginated on-chain activity feed ───────────────────
  if (req.method === "GET" && url.pathname === "/api/treasury-admin/events") {
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 50)));
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    try {
      const resp = await treasuryAdminGet(`/api/v1/events?limit=${limit}&page=${page}`);
      const list = resp?.data || [];
      const events = (Array.isArray(list) ? list : []).map((e) => ({
        type: String(e.event_type || "").toLowerCase(),
        amountAda: e.amount_lovelace ? adaFromLovelace(e.amount_lovelace) : null,
        dateIso: e.block_time?.iso || null,
        reason: String(e.reason || "").trim(),
        project: String(e.project?.project_name || "").trim(),
        projectId: String(e.project?.project_id || "").trim(),
        milestone: String(e.milestone?.label || e.milestone?.milestone_id || "").trim().replace(/\s+/g, " "),
        txHash: String(e.tx_hash || ""),
      }));
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" });
      res.end(JSON.stringify({ available: true, page, limit, events }));
    } catch (e) {
      console.error("[/api/treasury-admin/events]", e?.message || e);
      json(res, 200, { available: false, events: [] });
    }
    return;
  }

  // ── Treasury Explorer: heuristic proposal → project mapping ───────────────
  // No explicit key exists between a governance action and an admin-API project,
  // so we match on withdrawal amount + project-name similarity. Each link carries
  // a confidence so the UI can be honest about it. Cached 30 min (stable data).
  if (req.method === "GET" && url.pathname === "/api/treasury-admin/mapping") {
    const CACHE_KEY = "_treasuryAdminMappingCache_v1";
    const TTL_MS = 30 * 60 * 1000;
    const cache = global[CACHE_KEY];
    if (cache && Date.now() - cache.fetchedAt < TTL_MS) {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" });
      res.end(JSON.stringify(cache.data));
      return;
    }
    try {
      // Admin projects
      const projects = [];
      for (let page = 1; page <= 10; page++) {
        const resp = await treasuryAdminGet(`/api/v1/projects?limit=100&page=${page}`);
        const list = resp?.data || (Array.isArray(resp) ? resp : []);
        if (!Array.isArray(list) || list.length === 0) break;
        projects.push(...list);
        if (!(resp?.meta?.pagination?.has_next)) break;
      }
      // Governance treasury withdrawals from the live snapshot
      const proposalInfo = (snapshot && snapshot.proposalInfo) || {};
      const govActions = [];
      for (const [id, info] of Object.entries(proposalInfo)) {
        const gt = String(info?.governanceType || "").toLowerCase();
        if (!gt.includes("treasury")) continue;
        govActions.push({ id, name: String(info?.actionName || ""), outcome: String(info?.outcome || "") });
      }

      // Matching helpers
      const STOP = new Set(["the","a","an","of","for","and","to","in","on","by","with","withdrawal","treasury","budget","proposal","cardano","ada","initiative","program","project","administered","maintenance","withdraw","loan"]);
      const toks = (s) => new Set(String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w && !STOP.has(w) && w.length > 2));
      const jaccard = (a, b) => { const A = toks(a), B = toks(b); if (!A.size || !B.size) return 0; let i = 0; for (const x of A) if (B.has(x)) i++; return i / (A.size + B.size - i); };
      const stripBoiler = (n) => String(n).replace(/withdraw\s*₳?[0-9,.]*\s*(ada)?\s*(for)?/i, " ").replace(/administered by.*/i, " ");
      const parseAmt = (n) => { const m = String(n).replace(/,/g, "").match(/([0-9]{5,})/); return m ? Number(m[1]) : null; };

      const projectToProposal = {};
      const proposalToProjects = {};
      for (const p of projects) {
        const pAmt = Math.round(Number(p.initial_amount_lovelace || p.financials?.total_allocated_lovelace || 0) / 1e6);
        let best = null, bestScore = 0, bestAmt = false, bestName = 0;
        for (const g of govActions) {
          const gAmt = parseAmt(g.name);
          const amtMatch = pAmt > 0 && gAmt && Math.abs(gAmt - pAmt) <= Math.max(2, pAmt * 0.001);
          const nameScore = jaccard(p.project_name, stripBoiler(g.name));
          const score = nameScore + (amtMatch ? 0.6 : 0);
          if (score > bestScore) { bestScore = score; best = g; bestAmt = amtMatch; bestName = nameScore; }
        }
        if (!best || bestScore < 0.34) continue;
        const confidence = bestScore >= 0.6 ? "strong" : "medium";
        const f = p.financials || {};
        const projSummary = {
          projectId: String(p.project_id || ""),
          name: String(p.project_name || "").trim(),
          status: String(p.status || "").toLowerCase(),
          allocatedAda: adaFromLovelace(f.total_allocated_lovelace),
          withdrawnAda: adaFromLovelace(f.total_withdrawn_lovelace),
          drawdownPct: Number(f.total_allocated_lovelace) > 0
            ? Math.min(100, Math.round((Number(f.total_withdrawn_lovelace) / Number(f.total_allocated_lovelace)) * 100)) : 0,
        };
        projectToProposal[projSummary.projectId] = {
          proposalId: best.id, proposalName: best.name, outcome: best.outcome,
          confidence, score: Number(bestScore.toFixed(2)), amountMatched: bestAmt, nameScore: Number(bestName.toFixed(2)),
        };
        (proposalToProjects[best.id] = proposalToProjects[best.id] || []).push({ ...projSummary, confidence });
      }

      const data = {
        available: true,
        fetchedAt: Date.now(),
        projectCount: projects.length,
        matchedProjects: Object.keys(projectToProposal).length,
        matchedProposals: Object.keys(proposalToProjects).length,
        projectToProposal,
        proposalToProjects,
      };
      global[CACHE_KEY] = { data, fetchedAt: Date.now() };
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" });
      res.end(JSON.stringify(data));
    } catch (e) {
      if (cache) { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ...cache.data, stale: true })); return; }
      console.error("[/api/treasury-admin/mapping]", e?.message || e);
      json(res, 200, { available: false, projectToProposal: {}, proposalToProjects: {} });
    }
    return;
  }

  // ── Treasury Administration accountability (Intersect Administration API) ──
  // Post-approval execution of treasury withdrawals: vendor contracts (projects),
  // how much of the approved amount has actually been drawn down, milestone
  // progress, and paused/stalled projects. Read-only, no auth, on-chain data.
  // Cached server-side (never called from the browser) with retry + stale fallback.
  if (req.method === "GET" && url.pathname === "/api/treasury-admin") {
    const CACHE_KEY = "_treasuryAdminCache_v1";
    const TTL_MS = 5 * 60 * 1000;
    const cache = global[CACHE_KEY];
    if (cache && Date.now() - cache.fetchedAt < TTL_MS) {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" });
      res.end(JSON.stringify(cache.data));
      return;
    }

    const https2 = require("https");
    const ADMIN_HOST = "administration.info.intersectmbo.org";
    function adminGet(path) {
      return new Promise((resolve) => {
        const r = https2.request(
          { hostname: ADMIN_HOST, path, method: "GET",
            headers: { Accept: "application/json", "User-Agent": "civitas-proxy/1.0", Host: ADMIN_HOST } },
          (r2) => {
            const cs = [];
            r2.on("data", (c) => cs.push(c));
            r2.on("end", () => {
              if (r2.statusCode !== 200) { resolve(null); return; }
              try { resolve(JSON.parse(Buffer.concat(cs).toString())); } catch { resolve(null); }
            });
          }
        );
        r.setTimeout(20000, () => { r.destroy(); resolve(null); });
        r.on("error", () => resolve(null));
        r.end();
      });
    }
    async function adminGetRetry(path, tries = 4) {
      for (let i = 0; i < tries; i++) {
        const r = await adminGet(path);
        if (r) return r;
        await new Promise((x) => setTimeout(x, 700));
      }
      return null;
    }

    try {
      // Paginate projects (limit 100 covers current count with room to spare).
      const projects = [];
      let page = 1;
      for (; page <= 10; page++) {
        const resp = await adminGetRetry(`/api/v1/projects?limit=100&page=${page}`);
        const list = resp?.data || resp?.projects || (Array.isArray(resp) ? resp : []);
        if (!Array.isArray(list) || list.length === 0) break;
        projects.push(...list);
        const pg = resp?.meta?.pagination || resp?.pagination || {};
        if (!pg.has_next) break;
      }
      const status = await adminGetRetry("/api/v1/status");
      // Recent activity feed + treasury contract balance (best-effort; tolerate null).
      const eventsResp = await adminGetRetry("/api/v1/events?limit=25");
      const treasuryResp = await adminGetRetry("/api/v1/treasury");

      if (projects.length === 0) {
        // Serve stale cache if we have it; otherwise report unavailable (frontend hides the section).
        if (cache) {
          res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, max-age=30" });
          res.end(JSON.stringify({ ...cache.data, stale: true }));
          return;
        }
        json(res, 200, { available: false });
        return;
      }

      const adaOf = (l) => Math.round(Number(l || 0) / 1e6);
      let allocated = 0, withdrawn = 0, balance = 0;
      const byStatus = {};
      const ms = { total: 0, completed: 0, withdrawn: 0, pending: 0, paused: 0 };
      const rows = projects.map((p) => {
        const f = p.financials || {};
        const a = Number(f.total_allocated_lovelace || 0);
        const w = Number(f.total_withdrawn_lovelace || 0);
        allocated += a; withdrawn += w; balance += Number(f.current_balance_lovelace || 0);
        const st = String(p.status || "unknown").toLowerCase();
        byStatus[st] = (byStatus[st] || 0) + 1;
        const m = p.milestones_summary || {};
        ms.total += Number(m.total || 0); ms.completed += Number(m.completed || 0);
        ms.withdrawn += Number(m.withdrawn || 0); ms.pending += Number(m.pending || 0);
        ms.paused += Number(m.paused || 0);
        return {
          projectId: String(p.project_id || ""),
          name: String(p.project_name || "").trim(),
          status: st,
          allocatedAda: adaOf(a),
          withdrawnAda: adaOf(w),
          balanceAda: adaOf(f.current_balance_lovelace || 0),
          drawdownPct: a > 0 ? Math.min(100, Math.round((w / a) * 100)) : 0,
          milestones: {
            total: Number(m.total || 0),
            done: Number(m.completed || 0) + Number(m.withdrawn || 0),
            completed: Number(m.completed || 0),
            withdrawn: Number(m.withdrawn || 0),
            pending: Number(m.pending || 0),
            paused: Number(m.paused || 0),
          },
          fundedIso: p.fund_time?.iso || null,
          lastActivityIso: p.last_event_time?.iso || null,
          eventCount: Number(p.event_count || 0),
          fundTxHash: String(p.fund_tx_hash || ""),
        };
      });

      // Recent activity feed
      const evList = eventsResp?.data || eventsResp?.events || (Array.isArray(eventsResp) ? eventsResp : []);
      const recentEvents = (Array.isArray(evList) ? evList : []).slice(0, 20).map((e) => ({
        type: String(e.event_type || "").toLowerCase(),
        amountAda: e.amount_lovelace ? adaOf(e.amount_lovelace) : null,
        dateIso: e.block_time?.iso || e.block_time || null,
        project: String(e.project?.project_name || e.project?.project_id || "").trim(),
        milestone: String(e.milestone?.label || e.milestone?.milestone_id || "").trim().replace(/\s+/g, " "),
        txHash: String(e.tx_hash || ""),
      }));
      const eventsByType = status?.data?.totals?.events_by_type || {};
      const treasuryBalanceAda = treasuryResp?.data?.financials?.balance_lovelace
        ? adaOf(treasuryResp.data.financials.balance_lovelace) : null;
      rows.sort((a, b) => b.allocatedAda - a.allocatedAda);

      const data = {
        available: true,
        fetchedAt: Date.now(),
        syncedBlock: status?.data?.chain?.indexer_block || null,
        syncedAt: status?.data?.chain?.indexer_time?.iso || null,
        projectCount: projects.length,
        byStatus,
        allocatedAda: adaOf(allocated),
        withdrawnAda: adaOf(withdrawn),
        balanceAda: adaOf(balance),
        drawdownPct: allocated > 0 ? Number((withdrawn / allocated * 100).toFixed(1)) : 0,
        pausedCount: byStatus.paused || 0,
        treasuryBalanceAda,
        milestones: ms,
        eventsByType,
        eventTotal: status?.data?.totals?.events || null,
        recentEvents,
        projects: rows,
      };
      global[CACHE_KEY] = { data, fetchedAt: Date.now() };
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" });
      res.end(JSON.stringify(data));
    } catch (e) {
      if (cache) {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, max-age=30" });
        res.end(JSON.stringify({ ...cache.data, stale: true }));
        return;
      }
      console.error("[/api/treasury-admin]", e?.message || e);
      json(res, 200, { available: false, error: e?.message || "Failed to load treasury administration data." });
    }
    return;
  }

  // ── Treasury analytics (expanded NCL view) ────────────────────────────────
  if (req.method === "GET" && url.pathname === "/api/treasury") {
    const [current, previous] = await Promise.all([
      fetchNclSummary("current",  { allowStale: true, refreshInBackground: true }),
      fetchNclSummary("previous", { allowStale: true, refreshInBackground: true }),
    ]);

    function epochBreakdown(summary) {
      const byEpoch = {};
      for (const w of (summary.withdrawals || [])) {
        const ep = w.enactedEpoch ?? "?";
        byEpoch[ep] = (byEpoch[ep] || 0) + Number(w.amountAda || 0);
      }
      return Object.entries(byEpoch)
        .map(([epoch, ada]) => ({ epoch: Number(epoch), ada }))
        .sort((a, b) => a.epoch - b.epoch);
    }

    // Use the live snapshot directly for active/ratified proposals so we always
    // reflect the latest sync — pickBestSnapshotForApi can fall back to a stale
    // historical snapshot which misses recently submitted proposals.
    const proposalInfo = snapshot?.proposalInfo || {};

    function mapTreasuryProposal([proposalId, info]) {
      const amountLovelace = extractTreasuryWithdrawalLovelaceFromProposal(info);
      return {
        proposalId,
        title: info.actionName || proposalId,
        outcome: info.outcome,
        expirationEpoch: info.expirationEpoch ?? null,
        amountLovelace,
        amountAda: amountLovelace > 0 ? amountLovelace / 1_000_000 : (info.requestedAda ?? null),
      };
    }

    const treasuryCurrentEpoch = Number(snapshot?.latestEpoch || 0);

    const treasuryEntries = Object.entries(proposalInfo)
      .filter(([, info]) => String(info?.governanceType || "").toLowerCase().includes("treasury"));

    const ratified = treasuryEntries
      .filter(([, info]) => {
        const hasRatified = info?.ratifiedEpoch != null && Number(info.ratifiedEpoch) > 0;
        // Enacted (per the ratified+1 rule) → no longer pending payout.
        const isEnacted = effectiveTreasuryEnactedEpoch(info, treasuryCurrentEpoch) > 0;
        return hasRatified && !isEnacted;
      })
      .map(mapTreasuryProposal);

    const activePipeline = treasuryEntries
      .filter(([, info]) => {
        const outcome = String(info?.outcome || "").toLowerCase();
        const hasRatified = info?.ratifiedEpoch != null && Number(info.ratifiedEpoch) > 0;
        const hasEnacted = info?.enactedEpoch != null && Number(info.enactedEpoch) > 0;
        const hasExpired = (info?.expiredEpoch != null && Number(info.expiredEpoch) > 0) ||
                           (info?.droppedEpoch != null && Number(info.droppedEpoch) > 0);
        return outcome === "pending" && !hasRatified && !hasEnacted && !hasExpired;
      })
      .map(mapTreasuryProposal);

    function sumAda(rows) {
      return rows.reduce((sum, r) => sum + Number(r.amountAda || 0), 0);
    }

    json(res, 200, {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      currentEpoch: snapshot?.latestEpoch || null,
      periods: Object.values(NCL_PERIODS),
      current:  { ...current,  epochBreakdown: epochBreakdown(current) },
      previous: { ...previous, epochBreakdown: epochBreakdown(previous) },
      ratified,
      ratifiedTotalAda: sumAda(ratified),
      activePipeline,
      activePipelineTotalAda: sumAda(activePipeline),
    });
    return;
  }

  // ── Surveys (CIP-179): read from Tessera ────────────────────────────────
  if (req.method === "GET" && url.pathname === "/api/surveys") {
    try {
      const listing = await surveyReader().list();
      json(res, 200, {
        network: listing.network,
        currentEpoch: listing.currentEpoch,
        tip: listing.tip,
        fetchedAt: listing.fetchedAt,
        incomplete: listing.incomplete,
        counts: listing.counts,
        surveys: listing.surveys,
        tesseraAppUrl: TESSERA_APP_URL,
      });
    } catch (error) {
      surveyErrorResponse(res, error, "Failed to load surveys.");
    }
    return;
  }

  // Which governance actions link a survey (action id → surveys).
  if (req.method === "GET" && url.pathname === "/api/surveys/links") {
    try {
      json(res, 200, await surveyReader().linksByAction());
    } catch (error) {
      surveyErrorResponse(res, error, "Failed to load survey links.");
    }
    return;
  }

  // Whether a just-submitted response transaction has reached the index.
  {
    const m = url.pathname.match(/^\/api\/surveys\/tx\/([0-9a-fA-F]{64})$/);
    if (req.method === "GET" && m) {
      try {
        json(res, 200, await surveyReader().txState(m[1].toLowerCase()));
      } catch (error) {
        surveyErrorResponse(res, error, "Failed to check the transaction.");
      }
      return;
    }
  }

  // ── Surveys: one survey with its responses and informational tally ─────
  {
    const m = url.pathname.match(/^\/api\/surveys\/([0-9a-fA-F]{64})(?:\/(\d{1,5}))?$/);
    if (req.method === "GET" && m) {
      const key = `${m[1].toLowerCase()}:${Number(m[2] || 0)}`;
      try {
        const detail = await surveyReader().detail(key);
        if (!detail) { json(res, 404, { error: "Survey not found." }); return; }
        json(res, 200, detail);
      } catch (error) {
        surveyErrorResponse(res, error, "Failed to load survey.");
      }
      return;
    }
  }

  // ── CIP-179 survey linked by a governance action anchor ──────────────────
  if (req.method === "GET" && url.pathname === "/api/proposal-survey") {
    const proposalId = String(url.searchParams.get("proposalId") || "").trim();
    if (!proposalId) { json(res, 400, { error: "proposalId is required." }); return; }
    try {
      // The index already resolved the action's anchor link (and checked the
      // survey itself); only an action it has not linked yet is read from
      // the anchor directly, which covers indexing lag.
      let survey = await surveyReader().byAction(proposalId);
      let expirationEpoch = Number(survey?.govLinks?.find((l) => l.actionId === proposalId)?.endEpoch ?? NaN);
      let source = "index";
      if (!survey) {
        source = "anchor";
        // The action's anchor, from the metadata cache when this action was
        // already read, else from Blockfrost. Without a key, or when the read
        // fails, the index's answer (no link) stands.
        let anchor = null;
        const cachedMeta = proposalMetadataCache.get(proposalId)?.payload;
        if (cachedMeta?.json_metadata) {
          anchor = { jsonMetadata: cachedMeta.json_metadata, expiration: cachedMeta.expirationEpoch };
        } else if (BLOCKFROST_API_KEY) {
          try {
            const [rawMetadata, rawDetail] = await Promise.all([
              blockfrostGet(`/governance/proposals/${encodeURIComponent(proposalId)}/metadata`),
              blockfrostGet(`/governance/proposals/${encodeURIComponent(proposalId)}`).catch(() => null),
            ]);
            const metadata = await enrichProposalMetadataWithIpfsFallback(rawMetadata);
            anchor = { jsonMetadata: metadata?.json_metadata || null, expiration: rawDetail?.expiration };
          } catch (error) {
            console.warn(`[surveys] anchor read failed for ${proposalId}: ${error?.message || error}`);
          }
        }
        if (!anchor) {
          json(res, 200, { linked: false, source: "index" });
          return;
        }
        const link = await surveys.parseGovernanceLink(anchor.jsonMetadata);
        if (!link.surveyRef) {
          json(res, 200, { linked: false, source, problems: link.problems });
          return;
        }
        const surveyRef = `${link.surveyRef.txId}:${link.surveyRef.index}`;
        survey = await surveyReader().byRef(surveyRef);
        if (!survey) {
          json(res, 200, { linked: true, available: false, surveyRef, source, problem: "The linked survey is not in the index (unavailable or invalid)." });
          return;
        }
        expirationEpoch = Number(anchor.expiration ?? NaN);
      }
      const surveyRef = survey.key;
      const currentEpoch = await surveyReader().calendarEpoch().catch(() => null);
      const base = { linked: true, surveyRef, survey, proposalId, expirationEpoch: Number.isFinite(expirationEpoch) ? expirationEpoch : null, source, currentEpoch };
      if (!Number.isFinite(expirationEpoch) || expirationEpoch !== Number(survey.endEpoch)) {
        json(res, 200, { ...base, available: false, problem: "The survey end epoch does not match the governance action expiry epoch." });
        return;
      }
      if (survey.lifecycle === "cancelled") {
        json(res, 200, { ...base, available: false, problem: "The linked survey has been cancelled." });
        return;
      }
      if (survey.lifecycle === "untalliable") {
        json(res, 200, { ...base, available: false, problem: "The linked survey has an invalid definition." });
        return;
      }
      json(res, 200, { ...base, available: true });
    } catch (error) {
      surveyErrorResponse(res, error, "Failed to resolve the proposal survey.");
    }
    return;
  }

  // ── Live DRep lookup (for DReps not yet in the snapshot) ────────────────────
  if (req.method === "GET" && url.pathname === "/api/drep-live") {
    const drepId = String(url.searchParams.get("id") || "").trim();
    if (!drepId) { json(res, 400, { error: "id query parameter is required." }); return; }
    if (!BLOCKFROST_API_KEY) { json(res, 503, { error: "Blockfrost not configured." }); return; }
    try {
      const safeId = encodeURIComponent(drepId);
      const nowMs = Date.now();
      const CACHE_TTL_MS = 5 * 60 * 1000;
      const cached = drepMetaCache[drepId];
      let detailsValue = cached?.details || null;
      let metadataValue = cached?.metadata || null;
      const isFresh = cached && (nowMs - Number(cached.fetchedAt || 0)) < CACHE_TTL_MS;
      if (!isFresh) {
        const [detailsRes, metadataRes] = await Promise.allSettled([
          blockfrostGet(`/governance/dreps/${safeId}`),
          blockfrostGet(`/governance/dreps/${safeId}/metadata`)
        ]);
        detailsValue = detailsRes.status === "fulfilled" ? detailsRes.value : detailsValue;
        metadataValue = metadataRes.status === "fulfilled" ? metadataRes.value : metadataValue;
        drepMetaCache[drepId] = { fetchedAt: nowMs, details: detailsValue, metadata: metadataValue };
      }
      if (!detailsValue) { json(res, 404, { error: "DRep not found on chain." }); return; }
      const active = detailsValue.active === true;
      const retired = detailsValue.retired === true;
      const expired = detailsValue.expired === true;
      const payloadCache = new Map();
      const profile = metadataValue ? await resolveDrepProfileFromMetadataEnvelope(metadataValue, payloadCache) : null;
      let name = metadataValue ? resolveName(metadataValue.json_metadata, drepId) : "";
      if (!name && profile?.name) name = profile.name;
      if (!name && metadataValue) name = await resolveDrepNameFromMetadataEnvelope(metadataValue, new Map(), payloadCache);
      // Shadow-mode metadata verification (no-op unless GOV_META_VERIFY_SHADOW=1)
      const metadataVerification = metadataValue
        ? await shadowVerifyGovMetadata(metadataValue.url, metadataValue.hash, `drep ${drepId}`)
        : null;
      json(res, 200, {
        ...(metadataVerification ? { metadataVerification } : {}),
        id: drepId,
        name: name || "",
        status: retired ? "retired" : expired ? "expired" : active ? "active" : "inactive",
        active,
        retired,
        expired,
        activeEpoch: Number(detailsValue.active_epoch || 0) || null,
        lastActiveEpoch: Number(detailsValue.last_active_epoch || 0) || null,
        hasScript: detailsValue.has_script === true,
        votingPowerAda: Math.floor(Number(detailsValue.amount || 0) / 1_000_000),
        transparencyScore: metadataValue ? computeTransparencyScore(metadataValue) : 20,
        profile: profile || { name: "", bio: "", motivations: "", objectives: "", qualifications: "", email: "", imageUrl: "", references: [] },
        votes: [],
        consistency: 0,
        totalEligibleVotes: 0
      });
    } catch (e) {
      json(res, 502, { error: e?.message || "Failed to fetch live DRep data." });
    }
    return;
  }

  // ── CIP index ──────────────────────────────────────────────────────────────
  if (req.method === "GET" && url.pathname === "/api/cips") {
    try {
      const now = Date.now();
      if (!cipIndexCache.cips.length || (now - cipIndexCache.fetchedAt) > CIP_INDEX_TTL_MS) {
        const cips = await fetchCipIndex();
        cipIndexCache = { fetchedAt: now, cips };
      }
      json(res, 200, { cips: cipIndexCache.cips, cachedAt: new Date(cipIndexCache.fetchedAt).toISOString(), count: cipIndexCache.cips.length });
    } catch (e) {
      // Return stale cache if available rather than a hard error
      if (cipIndexCache.cips.length) {
        json(res, 200, { cips: cipIndexCache.cips, cachedAt: new Date(cipIndexCache.fetchedAt).toISOString(), count: cipIndexCache.cips.length, stale: true });
      } else {
        json(res, 502, { error: e?.message || "Failed to fetch CIP index." });
      }
    }
    return;
  }

  // ── CIP detail ─────────────────────────────────────────────────────────────
  {
    const cipMatch = url.pathname.match(/^\/api\/cips\/(CIP-[\w-]+)$/i);
    if (req.method === "GET" && cipMatch) {
      const cipId = cipMatch[1].toUpperCase();
      try {
        const now = Date.now();
        const cached = cipContentCache[cipId];
        if (!cached || (now - cached.fetchedAt) > CIP_CONTENT_TTL_MS) {
          const data = await fetchCipContent(cipId);
          if (!data) { json(res, 404, { error: "CIP not found." }); return; }
          cipContentCache[cipId] = { ...data, fetchedAt: now };
        }
        const { fetchedAt, ...payload } = cipContentCache[cipId];
        json(res, 200, { ...payload, cachedAt: new Date(fetchedAt).toISOString() });
      } catch (e) {
        json(res, 502, { error: e?.message || "Failed to fetch CIP." });
      }
      return;
    }
  }

  // ── /api/intersect — live Intersect treasury withdrawal vote tracker ─────────
  // Shared Ekklesia DRep-votes fetcher (same logic as /ekklesia-drep-votes, extracted here
  // so /api/intersect can warm the cache without a self-HTTP call).
  async function getEkklesiaVotesCached() {
    const CACHE_KEY = "_drepVotesCache_v3";
    const CACHE_TTL_MS = 5 * 60 * 1000;
    if (global[CACHE_KEY] && Date.now() - global[CACHE_KEY].fetchedAt < CACHE_TTL_MS) {
      return global[CACHE_KEY].data;
    }
    const https2 = require("https");
    const ekkHost = "intersect.ekklesia.vote";
    function ekkFetch(path) {
      return new Promise((resolve) => {
        const r = https2.request(
          { hostname: ekkHost, path, method: "GET",
            headers: { Accept: "application/json", "User-Agent": "civitas-proxy/1.0", Host: ekkHost } },
          (r2) => {
            const cs = [];
            r2.on("data", c => cs.push(c));
            r2.on("end", () => {
              if (r2.statusCode !== 200) { resolve(null); return; }
              try { resolve(JSON.parse(Buffer.concat(cs).toString())); } catch { resolve(null); }
            });
          }
        );
        r.setTimeout(12000, () => { r.destroy(); resolve(null); });
        r.on("error", () => resolve(null));
        r.end();
      });
    }
    const voters = [];
    for (let page = 1; ; page++) {
      const d = await ekkFetch(`/api/v0/voters?limit=100&page=${page}`);
      if (!d?.data?.length) break;
      voters.push(...d.data);
      if (page >= (d?.pagination?.totalPages ?? 1)) break;
    }
    const nameMap = Object.fromEntries(voters.map(v => [v.userId, v.name || ""]));
    const BATCH = 5;
    const allDetails = [];
    for (let i = 0; i < voters.length; i += BATCH) {
      const batch = voters.slice(i, i + BATCH);
      const results = await Promise.all(batch.map(v => ekkFetch(`/api/v0/voters/${encodeURIComponent(v.userId)}`)));
      allDetails.push(...results.filter(Boolean));
      if (i + BATCH < voters.length) await new Promise(r => setTimeout(r, 300));
    }
    const map = {};
    for (const detail of allDetails) {
      if (!Array.isArray(detail?.votes)) continue;
      const name = nameMap[detail.userId] || "";
      // Aggregate proposals across ALL of a voter's ballots. Selecting a single
      // ballot by proposal-count heuristic silently dropped votes for anyone who
      // voted on fewer than 60 budget proposals. proposalIds are unique per ballot,
      // so a per-proposal lookup naturally resolves to the correct ballot. Dedupe
      // per (voter, proposalId) in case a proposal appears in multiple ballots.
      const seenProps = new Set();
      const sortedBallots = [...detail.votes].sort((a, b) => (b.proposals?.length ?? 0) - (a.proposals?.length ?? 0));
      for (const ballot of sortedBallots) {
        if (!Array.isArray(ballot?.proposals)) continue;
        const votingPower = ballot.votingPower ?? 0;
        for (const prop of ballot.proposals) {
          if (!prop?.proposalId || seenProps.has(prop.proposalId)) continue;
          seenProps.add(prop.proposalId);
          if (!map[prop.proposalId]) map[prop.proposalId] = [];
          map[prop.proposalId].push({ userId: detail.userId, name, vote: prop.vote?.[0] ?? "—", votingPower });
        }
      }
    }
    const payload = { votes: map, allVoters: allDetails.map(d => ({ userId: d.userId, name: nameMap[d.userId] || "" })) };
    global[CACHE_KEY] = { data: payload, fetchedAt: Date.now() };
    return payload;
  }
  // ─────────────────────────────────────────────────────────────────────────────
  // Uses Civitas in-memory snapshot (same data that powers /api/accountability)
  // plus the Ekklesia DRep votes cache from /ekklesia-drep-votes.
  // No external API calls — 100% from what Civitas already fetches.
  if (req.method === "GET" && url.pathname === "/api/intersect") {
    // Tracked proposals — selected via ?proposal=<key>, defaults to "intersect".
    const INTERSECT_TRACKS = {
      intersect: {
        govActionId: "gov_action1k02990lhw6wh74t7c6ufw3mqaek9ujtvyan99dj5qv5kvcs7pn8sgx6wlxf",
        ekkProposalId: "6a1512d73ea9a75799cf8f1c",
      },
      tsc: {
        govActionId: "gov_action1k02990lhw6wh74t7c6ufw3mqaek9ujtvyan99dj5qv5kvcs7pn8sxypfkyr",
        ekkProposalId: "6a1512d73ea9a75799cf8f13",
      },
      // On-chain only — this action was never on an Ekklesia ballot.
      blockfrost: {
        govActionId: "gov_action12sumv9qky4pkenmqp7gshv9nxqdk9zyn8gkd77fewkyy3t5tnxtsq457vgq",
        ekkProposalId: null,
      },
    };
    const trackKey = String(url.searchParams.get("proposal") || "intersect").toLowerCase();
    const track = INTERSECT_TRACKS[trackKey] || INTERSECT_TRACKS.intersect;
    const INTERSECT_GOV_ACTION = track.govActionId;
    const INTERSECT_EKK_PROPOSAL = track.ekkProposalId;

    try {
      // 1. Pull from Civitas live snapshot; fall back to seed file if snapshot not yet populated
      const liveDreps = Array.isArray(snapshot?.dreps) && snapshot.dreps.length > 0;
      const snap = liveDreps ? snapshot : (() => {
        try { return JSON.parse(require("fs").readFileSync(SNAPSHOT_SEED_PATH, "utf8")); } catch { return null; }
      })();
      if (!snap || !Array.isArray(snap.dreps) || snap.dreps.length === 0) {
        json(res, 503, { error: "Snapshot not yet available. Please retry in a moment." });
        return;
      }
      const allDreps = snap.dreps;
      const specialDreps = snap?.specialDreps || {};
      const alwaysNoConfAda = Number(specialDreps?.alwaysNoConfidence?.votingPowerAda || 0);

      // Regular DReps (not drep_always_*). Retired/expired stay VISIBLE but are
      // excluded from tallies and the denominator (counted=false).
      const regularDreps = allDreps.filter(d => !String(d.id || "").startsWith("drep_always"));
      const activeDreps = regularDreps.filter(d => isActiveCalendarDrep(d));
      const totalActiveAda = activeDreps.reduce((s, d) => s + Number(d.votingPowerAda || 0), 0) + alwaysNoConfAda;

      // 2. Ekklesia votes — use cache or fetch fresh (shared function above).
      //    Skip entirely for on-chain-only tracks (no Ekklesia ballot).
      const ekkData = INTERSECT_EKK_PROPOSAL
        ? await getEkklesiaVotesCached().catch(() => ({ votes: {}, allVoters: [] }))
        : { votes: {}, allVoters: [] };
      const ekkVotesRaw = (ekkData.votes[INTERSECT_EKK_PROPOSAL] || []);

      // Keep any Ekklesia voter that appears in the Civitas snapshot (active or not)
      const regularIds = new Set(regularDreps.map(d => d.id.toLowerCase()));
      const ekkVotes = ekkVotesRaw.filter(v => regularIds.has(v.userId.toLowerCase()));
      const ekkById = Object.fromEntries(ekkVotes.map(v => [v.userId.toLowerCase(), v.vote]));
      const ekkNameById = Object.fromEntries(ekkVotes.map(v => [v.userId.toLowerCase(), v.name || ""]));

      // 3. On-chain votes — read from each DRep's vote data in the snapshot.
      //    Live synced snapshot uses votesByProposal (Map); seed snapshot uses votes (Array).
      const onChainById = {};
      const onChainAtById = {};
      const onChainEntryById = {};
      for (const d of regularDreps) {
        let entry = null;
        if (d.votesByProposal instanceof Map) {
          entry = d.votesByProposal.get(INTERSECT_GOV_ACTION) || null;
        } else if (Array.isArray(d.votes)) {
          entry = d.votes.find(v => v.proposalId === INTERSECT_GOV_ACTION) || null;
        }
        if (entry?.vote) {
          onChainById[d.id.toLowerCase()] = entry.vote;
          onChainAtById[d.id.toLowerCase()] = entry.votedAtUnix || null;
          onChainEntryById[d.id.toLowerCase()] = entry;
        }
      }

      const latestOnChainAt = Object.values(onChainAtById).filter(Boolean).length > 0
        ? Math.max(...Object.values(onChainAtById).filter(Boolean)) * 1000
        : null;

      // 4. Build display list: top-500 active DReps by VP, PLUS any retired/expired
      //    DRep that voted (Ekklesia or on-chain) — visible but not counted.
      const top500 = [...activeDreps]
        .sort((a, b) => Number(b.votingPowerAda) - Number(a.votingPowerAda))
        .slice(0, 500);
      const top500Ids = new Set(top500.map(d => d.id.toLowerCase()));
      const inactiveVoters = regularDreps.filter(d => {
        const id = d.id.toLowerCase();
        if (top500Ids.has(id) || isActiveCalendarDrep(d)) return false;
        return !!(ekkById[id] || onChainById[id]);
      });

      const dreps = [...top500, ...inactiveVoters].map((d, i) => {
        const id = d.id.toLowerCase();
        const ekkVote = ekkById[id] || "";
        const onChainVote = onChainById[id] || "";
        const hybridVote = onChainVote || ekkVote;
        const vpAda = Number(d.votingPowerAda || 0);
        const entry = onChainEntryById[id] || null;
        const rationaleUrl = String(entry?.rationaleUrl || entry?.anchorUrl || "").trim();
        const hasRationale = !!(entry?.hasRationale || rationaleUrl);
        const voteTxHash = String(entry?.voteTxHash || "").trim();
        const counted = isActiveCalendarDrep(d);
        return {
          rank: i + 1,
          id: d.id,
          name: d.name || ekkNameById[id] || "",
          vpAda,
          ekkVote,
          onChainVote,
          hybridVote,
          mismatch: !!(onChainVote && ekkVote && onChainVote !== ekkVote),
          inEkklesia: !!ekkVote,
          votedOnChain: !!onChainVote,
          votedAtUnix: onChainAtById[id] || null,
          rationaleUrl,
          hasRationale,
          voteTxHash,
          status: String(d.status || "active"),
          counted,
        };
      });

      // 5. Compute stats — only counted (active) DReps contribute
      function calcStats(list, hybridOnly = false) {
        let yesAda = 0, noAda = 0, absAda = 0, yesCt = 0, noCt = 0, absCt = 0;
        for (const d of list) {
          if (!d.counted) continue;
          const v = hybridOnly ? d.hybridVote : d.onChainVote;
          if (!v) continue;
          if (v === "Yes")    { yesAda += d.vpAda; yesCt++; }
          else if (v === "No"){ noAda  += d.vpAda; noCt++;  }
          else                { absAda += d.vpAda; absCt++; }
        }
        const denom = totalActiveAda - absAda;
        return { yesAda, noAda, absAda, yesCt, noCt, absCt, denom, yesPct: denom > 0 ? yesAda / denom : 0, total: yesCt + noCt + absCt };
      }

      const onChainStats  = calcStats(dreps, false);
      const hybridStats   = calcStats(dreps, true);

      const result = {
        govActionId: INTERSECT_GOV_ACTION,
        totalActiveAda,
        alwaysNoConfAda,
        snapshotAge: snap?.generatedAt || null,
        fetchedAt: Date.now(),
        latestOnChainAt,
        ekklesiaVoterCount: ekkVotes.length,
        ekklesiaFetchedAt: global["_drepVotesCache_v3"]?.fetchedAt || null,
        onChainStats,
        hybridStats,
        dreps,
      };

      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, max-age=30" });
      res.end(JSON.stringify(result));
    } catch (e) {
      console.error("[/api/intersect]", e);
      json(res, 500, { error: e?.message || "Failed to load Intersect data." });
    }
    return;
  }

  if (url.pathname.startsWith("/api/")) {
    json(res, 404, { error: "Not Found" });
    return;
  }

  // ── robots.txt ─────────────────────────────────────────────────────────────
  if (req.method === "GET" && url.pathname === "/robots.txt") {
    const sitemapLine = CANONICAL_URL ? `Sitemap: ${CANONICAL_URL}/sitemap.xml\n` : "";
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=86400" });
    res.end(`User-agent: *\nAllow: /\nDisallow: /api/\n${sitemapLine}`);
    return;
  }

  // ── sitemap.xml ─────────────────────────────────────────────────────────────
  if (req.method === "GET" && url.pathname === "/sitemap.xml") {
    const base = CANONICAL_URL || "";
    const lastmod = snapshot.generatedAt
      ? new Date(snapshot.generatedAt).toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10);

    const staticRoutes = [
      { path: "/", freq: "hourly", priority: "1.0" },
      { path: "/actions", freq: "hourly", priority: "0.9" },
      { path: "/dreps", freq: "daily", priority: "0.8" },
      { path: "/spos", freq: "daily", priority: "0.8" },
      { path: "/committee", freq: "daily", priority: "0.8" },
      { path: "/treasury", freq: "daily", priority: "0.7" },
      { path: "/stats", freq: "daily", priority: "0.7" },
      { path: "/constitution", freq: "weekly", priority: "0.7" },
      { path: "/surveys", freq: "daily", priority: "0.6" },
      { path: "/guide", freq: "weekly", priority: "0.6" },
      { path: "/about", freq: "monthly", priority: "0.5" },
    ];

    const urlTag = ({ loc, lastmod: lm, freq, priority }) =>
      `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${lm || lastmod}</lastmod>\n    <changefreq>${freq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`;

    const staticTags = staticRoutes.map((r) => urlTag({ loc: `${base}${r.path}`, freq: r.freq, priority: r.priority }));

    const proposalTags = Object.keys(snapshot.proposalInfo || {}).map((pid) =>
      urlTag({ loc: `${base}/actions/${encodeURIComponent(pid)}`, freq: "daily", priority: "0.8" })
    );

    const drepTags = (snapshot.dreps || []).map((d) =>
      urlTag({ loc: `${base}/dreps/${encodeURIComponent(d.id)}`, freq: "weekly", priority: "0.6" })
    );

    const spoTags = (snapshot.spos || []).map((s) =>
      urlTag({ loc: `${base}/spos/${encodeURIComponent(s.id)}`, freq: "weekly", priority: "0.5" })
    );

    const ccTags = (snapshot.committeeMembers || []).map((m) =>
      urlTag({ loc: `${base}/committee/${encodeURIComponent(m.id)}`, freq: "weekly", priority: "0.5" })
    );

    const allTags = [...staticTags, ...proposalTags, ...drepTags, ...spoTags, ...ccTags].join("\n");
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${allTags}\n</urlset>`;

    res.writeHead(200, { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" });
    res.end(xml);
    return;
  }

  // Server-side aggregation of per-DRep votes (cached, avoids 100+ browser-visible 404s)
  if (url.pathname === "/ekklesia-drep-votes") {
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": req.headers.origin || "*",
      "Access-Control-Allow-Credentials": "true",
      "Cache-Control": "public, max-age=300",
    });
    try {
      const payload = await getEkklesiaVotesCached();
      res.end(JSON.stringify(payload));
    } catch (e) {
      res.end(JSON.stringify({ votes: {}, allVoters: [] }));
    }
    return;
  }

  serveStatic(req, res);
});

let listenRetryCount = 0;
const LISTEN_MAX_RETRIES = Number(process.env.LISTEN_MAX_RETRIES || 20);
const LISTEN_RETRY_DELAY_MS = Number(process.env.LISTEN_RETRY_DELAY_MS || 1000);

function bindServer() {
  server.listen(PORT, HOST, () => {
    listenRetryCount = 0;
    console.log(`Server running at http://${HOST}:${PORT}`);
    // Do heavy snapshot/cache initialization after the socket is bound so
    // local UI loads don't fail with ERR_CONNECTION_REFUSED during startup.
    setTimeout(runStartupInitialization, 0);
  });
}

server.on("error", (error) => {
  if (error?.code === "EADDRINUSE" && listenRetryCount < LISTEN_MAX_RETRIES) {
    listenRetryCount += 1;
    console.warn(
      `Port ${PORT} is in use. Retry ${listenRetryCount}/${LISTEN_MAX_RETRIES} in ${LISTEN_RETRY_DELAY_MS}ms...`
    );
    setTimeout(bindServer, LISTEN_RETRY_DELAY_MS);
    return;
  }
  throw error;
});

bindServer();
