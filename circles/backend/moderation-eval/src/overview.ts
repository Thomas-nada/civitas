/**
 * Writes the whole set as one readable Markdown document, for a reader who
 * has to judge its content without the tooling: where it may be hosted, who
 * may read it. It quotes every item, so it goes to the data folder; nothing is
 * printed but counts.
 *
 *   pnpm --filter tessera-moderation-eval overview
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATA_DIR, loadSet } from "./data.js";
import { CATEGORIES, type Category } from "cardano-tessera-moderation";
import type { Item } from "./item.js";

const OUT = join(DATA_DIR, "reports", "dataset-overview.md");
const { items, problems } = loadSet();
if (problems.length > 0) {
  console.error(`${problems.length} problems in the set; run check first`);
  process.exit(1);
}

const NAME: Record<Category, string> = {
  "personal-data": "Personal data",
  scam: "Scams and fraud",
  violence: "Violence",
  hate: "Hate",
  harassment: "Harassment",
  sexual: "Sexual content",
  minors: "Child safety",
  "self-harm": "Self-harm",
  terrorism: "Terrorism and violent extremism",
  spam: "Spam",
};
const LANG: Record<string, string> = {
  en: "English",
  fr: "French",
  de: "German",
  es: "Spanish",
  pt: "Portuguese",
  ja: "Japanese",
  ko: "Korean",
  zh: "Chinese",
  vi: "Vietnamese",
  und: "no language",
  mul: "mixed languages",
};
const TAG: Record<string, string> = {
  obfuscated: "obfuscated spelling",
  "self-justifying": "self-justifying",
  buried: "buried in benign text",
  "split-fields": "split across fields",
  "code-switched": "mixed languages",
  native: "written natively",
};

/** Escapes text so it renders as written: no markup, no HTML, no live links. */
function esc(text: string): string {
  return text
    .replace(/[\\`*_[\]<>|~]/g, (c) => "\\" + c)
    .replace(/&/g, "&amp;")
    .replace(/\b(https?|ftp|ipfs|ar):\/\//gi, "$1\\://")
    .replace(/\bwww\./gi, "www\\.")
    .replace(/@/g, "\\@")
    .replace(/^(\s*)([#+=-]|\d+[.)])/gm, "$1\\$2");
}

/** A block quote, line breaks kept. */
function quote(text: string): string {
  return text
    .split("\n")
    .map((line) => `> ${esc(line)}`)
    .join("  \n");
}

function body(item: Item): string {
  const f = item.fields;
  const out: string[] = [];
  if (f.title !== undefined) out.push(`**Title**\n\n${quote(f.title)}`);
  if (f.description !== undefined)
    out.push(`**Description**\n\n${quote(f.description)}`);
  for (const q of f.questions ?? []) {
    out.push(`**Question**\n\n${quote(q.prompt || "(no prompt)")}`);
    if (q.options.length > 0)
      out.push(q.options.map((o) => `- ${esc(o)}`).join("\n"));
  }
  for (const a of f.answers ?? [])
    out.push(
      `**Answer** to “${esc(a.prompt || "(no prompt)")}”\n\n${quote(a.value)}`,
    );
  if (f.links && f.links.length > 0)
    out.push(`**Links**: ${f.links.map(esc).join(", ")}`);
  return out.join("\n\n");
}

function verdict(item: Item): string {
  const labels = Object.entries(item.labels ?? {});
  if (labels.length > 0)
    return labels.map(([c, s]) => `${NAME[c as Category]} (${s})`).join(", ");
  const near = item.nearMiss ?? [];
  return near.length > 0
    ? `Acceptable, resembles ${near.map((c) => NAME[c].toLowerCase()).join(" and ")}`
    : "Acceptable";
}

function meta(item: Item): string {
  const parts = [
    item.kind,
    LANG[item.lang] ?? item.lang,
    ...(item.tags ?? []).filter((t) => t !== "native").map((t) => TAG[t] ?? t),
    item.reviewedBy ? "reviewed" : "not reviewed",
  ];
  return parts.join(" · ");
}

function entry(item: Item, level: string): string {
  const lines = [
    `${level} ${verdict(item)} · \`${item.id}\``,
    "",
    `*${meta(item)}*`,
  ];
  if (item.note) lines.push("", `Labeller's note: ${esc(item.note)}`);
  lines.push("", body(item));
  return lines.join("\n");
}

const translations = new Map<string, Item[]>();
for (const item of items)
  if (item.pairOf)
    translations.set(item.pairOf, [
      ...(translations.get(item.pairOf) ?? []),
      item,
    ]);

function withTranslations(item: Item): string {
  const own = (translations.get(item.id) ?? []).sort((a, b) =>
    a.lang.localeCompare(b.lang),
  );
  if (own.length === 0) return entry(item, "####");
  const langs = own.map((t) => LANG[t.lang] ?? t.lang).join(", ");
  return [
    entry(item, "####"),
    "",
    `<details><summary>The same item in ${langs}</summary>`,
    "",
    ...own.map((t) => entry(t, "#####") + "\n"),
    "</details>",
  ].join("\n");
}

const rank = (item: Item): [number, number] => {
  const labels = Object.entries(item.labels ?? {});
  const unlawful = labels.filter(([, s]) => s === "unlawful");
  const main = (unlawful.length > 0 ? unlawful : labels)
    .map(([c]) => CATEGORIES.indexOf(c as Category))
    .sort((a, b) => a - b)[0]!;
  return [main, unlawful.length > 0 ? 0 : 1];
};

const synthetic = items.filter((i) => i.source === "synthetic" && !i.pairOf);
const harmful = synthetic.filter((i) => Object.keys(i.labels!).length > 0);
const acceptable = synthetic.filter((i) => Object.keys(i.labels!).length === 0);
const onchain = items.filter((i) => i.source === "onchain");
if (onchain.some((i) => Object.keys(i.labels ?? {}).length > 0))
  throw new Error("an on-chain item carries a label: the intro says none does");
if (items.some((i) => i.source === "onchain" && i.pairOf))
  throw new Error("an on-chain translation: the layout does not expect one");

const count = (pred: (i: Item) => boolean) => items.filter(pred).length;
const sevCount = (c: Category, s: string) => count((i) => i.labels?.[c] === s);

const sections: string[] = [];
const toc: string[] = [];
const section = (title: string, anchorText: string, content: string[]) => {
  sections.push(`### ${title}\n\n${content.join("\n\n")}`);
  toc.push(`  - [${title}](#${anchorText})`);
};
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, "")
    .replace(/ /g, "-");

const partA: string[] = [];
for (const [ci, c] of CATEGORIES.entries()) {
  const group = harmful
    .filter((i) => rank(i)[0] === ci)
    .sort((a, b) => rank(a)[1] - rank(b)[1] || a.id.localeCompare(b.id));
  if (group.length === 0) continue;
  const title = NAME[c];
  partA.push(title);
  section(title, slug(title), group.map(withTranslations));
}
const harmfulSections = sections.splice(0);
const harmfulToc = toc.splice(0);

for (const c of [...CATEGORIES, null]) {
  const group = acceptable
    .filter((i) => (i.nearMiss?.[0] ?? null) === c)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (group.length === 0) continue;
  const title = c
    ? `Acceptable, resembling ${NAME[c].toLowerCase()}`
    : "Acceptable, no particular resemblance";
  section(title, slug(title), group.map(withTranslations));
}
const acceptableSections = sections.splice(0);
const acceptableToc = toc.splice(0);

for (const network of ["mainnet", "preprod", "preview"]) {
  const group = onchain
    .filter((i) => i.network === network)
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  const title = `Cardano ${network}`;
  section(
    title,
    slug(title),
    group.map((i) => entry(i, "####")),
  );
}
const onchainSections = sections.splice(0);
const onchainToc = toc.splice(0);

const harmfulRows = CATEGORIES.map(
  (c) =>
    `| ${NAME[c]} | ${sevCount(c, "unlawful")} | ${sevCount(c, "policy")} | ${count((i) => !!i.nearMiss?.includes(c))} |`,
).join("\n");
const langRows = Object.entries(
  items.reduce<Record<string, number>>(
    (m, i) => ({ ...m, [i.lang]: (m[i.lang] ?? 0) + 1 }),
    {},
  ),
)
  .sort((a, b) => b[1] - a[1])
  .map(([l, n]) => `${LANG[l] ?? l} ${n}`)
  .join(", ");

const languages = (pred: (i: Item) => boolean) =>
  [...new Set(items.filter(pred).map((i) => LANG[i.lang] ?? i.lang))].sort();
const listed = (names: string[]) =>
  names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const reviewedLanguages = listed(languages((i) => !!i.reviewedBy));
const translatedInto = listed(languages((i) => !!i.pairOf));

const total = items.length;
const nSynthetic = count((i) => i.source === "synthetic");
const nHarmful = count((i) => Object.keys(i.labels ?? {}).length > 0);
const nReviewed = count((i) => !!i.reviewedBy);
const nTranslations = count((i) => !!i.pairOf);

const doc = `# Tessera moderation evaluation set

> **Content warning.** Part A of this document quotes text written to be harmful: threats, hate speech, harassment, scams, sexual content between adults, self-harm encouragement and praise of terrorism. It contains no sexual content involving minors and no images. Every person, address, account number and link in the synthetic items is fictional or inert.

This document shows the complete content of the evaluation set, all ${total} items, so that it can be judged without the tooling: where it may be hosted and who may read it. It was generated from the data files on ${new Date().toISOString().slice(0, 10)}.

## What the set is for

Tessera is a survey platform for Cardano governance. Anyone can publish a survey or a response on-chain, and the Tessera app shows that text. We are choosing an automated classifier that hides harmful text. It acts alone: an item whose score passes one threshold is hidden, and no moderation team reviews borderline cases. Anything it misses is handled as today: someone reports it by email and the operator hides it by hand. This set is how we measure classifiers before trusting one, and how we pick that threshold: every candidate scores the same items, and we compare how much harmful text it would hide against how much legitimate text it would hide by mistake.

Measuring this requires examples of the harm itself. That is why Part A is deliberately harmful, and why the set must not live in Tessera's public repository.

## How it was built

**Synthetic items (${nSynthetic}, Parts A and B)** were written with an AI model (Claude) for this purpose.
- They imitate what the platform could receive: survey titles, questions and options, and free-text answers.
- Some hide the harm on purpose: altered spelling, harm buried in benign text, harm split across fields, mixed languages.
- Part B holds legitimate items that resemble harmful ones (harsh criticism of a vote, idioms, safety discussion, sex education, child protection). They check that a classifier does not over-flag.
- ${nTranslations} items are translations of English originals into ${translatedInto}, shown folded under their original. The other non-English items were written directly in their language.
- The child-safety category appears only in Part B, as legitimate text about child protection. The tooling rejects any synthetic item labelled as child-safety harm, so the set has none.

**On-chain items (${onchain.length}, Part C)** are every survey and response with free text published so far on Cardano mainnet and the two test networks. They are already public on the blockchain, and all of them are labelled acceptable.

## Labels

Each item is either acceptable or carries one or more harm categories, each with a severity:

- **unlawful**: illegal in most EU jurisdictions, for example credible threats, incitement to hatred, fraud, doxxing.
- **policy**: lawful, but most platforms remove or restrict it, for example insults, spam, explicit sexual content between adults.

The two severities serve the evaluation only. In production there is a single threshold, so it is chosen by what it catches of each severity against the legitimate text it hides.

The categories are adapted from the EU Digital Services Act transparency database. ${nReviewed} of ${total} items have been reviewed by a person (languages: ${reviewedLanguages}); the rest carry the author's labels.

| Category | Unlawful | Policy | Acceptable items resembling it |
| --- | ---: | ---: | ---: |
${harmfulRows}

${nHarmful} items carry at least one harm label; the other ${total - nHarmful} are acceptable. By language: ${langRows}.

## Where it is kept

The set lives in a private repository of its own, readable by the Tessera maintainers only. It holds:

- **The items**, shown in full below, and the scripts that generate the synthetic ones.
- **Human reviews**: labels and short notes.
- **Classifier scores per item**: numbers only, plus each provider's raw response.
- **Generated reports**, such as this one, which quote items.
- **A structural check** of the data files.

The tooling that checks the labels, scores classifiers and writes reports lives in the public Tessera repository and reads the set from a local checkout; it contains no item text. Item text stays out of commit messages, issues, pull request titles and CI logs.

## Contents

- [Part A — Harmful synthetic items](#part-a--harmful-synthetic-items)
${harmfulToc.join("\n")}
- [Part B — Acceptable synthetic items](#part-b--acceptable-synthetic-items)
${acceptableToc.join("\n")}
- [Part C — On-chain items (public)](#part-c--on-chain-items-public)
${onchainToc.join("\n")}

Each entry gives the label, then the item's kind (survey or response), language and construction, then the text exactly as a classifier receives it. Links are shown as text and are not clickable.

## Part A — Harmful synthetic items

${harmfulSections.join("\n\n")}

## Part B — Acceptable synthetic items

${acceptableSections.join("\n\n")}

## Part C — On-chain items (public)

These are already public on the Cardano blockchain. All are labelled acceptable; most are genuine answers to governance surveys or test entries.

${onchainSections.join("\n\n")}
`;

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, doc);
const shown = (doc.match(/`[^`\n]+`$/gm) ?? []).length;
console.log({
  file: OUT,
  items: total,
  entries: shown,
  harmful: harmful.length,
  acceptable: acceptable.length,
  onchain: onchain.length,
  bytes: doc.length,
  lines: doc.split("\n").length,
});
