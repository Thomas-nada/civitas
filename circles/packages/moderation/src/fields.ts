import type {
  Metadatum,
  OptionsOrCount,
  Question as Cip179Question,
  SurveyDefinition,
  SurveyResponse,
} from "cip-179";
import { applyPresentation, parsePresentation } from "cardano-tessera-core";

export interface Question {
  readonly prompt: string;
  readonly options: readonly string[];
}

export interface Answer {
  /** The answered question's prompt, as context for the value. */
  readonly prompt: string;
  readonly value: string;
}

/** The free text a classifier sees, in on-chain order. */
export interface Fields {
  readonly title?: string;
  readonly description?: string;
  readonly questions?: readonly Question[];
  readonly answers?: readonly Answer[];
  /** Anchor URIs: content, method schemas, rationale. */
  readonly links?: readonly string[];
}

/**
 * The definition as the website shows it: with its verified content-anchor
 * document applied, or as on chain without one or when the document is not
 * a presentation document.
 */
export function presented(
  definition: SurveyDefinition,
  document: unknown,
): SurveyDefinition {
  if (document === undefined) return definition;
  try {
    return applyPresentation(definition, parsePresentation(document));
  } catch {
    return definition;
  }
}

/** Every piece of free text a survey definition publishes. */
export function surveyFields(definition: SurveyDefinition): Fields {
  const links = [
    ...(definition.contentAnchor ? [definition.contentAnchor.uri] : []),
    ...definition.questions.flatMap((q) =>
      q.type === "custom" ? [q.methodSchema.uri] : [],
    ),
  ];
  return compact({
    title: definition.title,
    description: definition.description,
    questions: definition.questions
      .map(question)
      .filter((q) => q.prompt !== "" || q.options.length > 0),
    links,
  });
}

/**
 * Every piece of free text a response publishes: its custom answers, each
 * with its question's prompt, and its rationale anchor. A sealed response has
 * none until it is revealed.
 */
export function responseFields(
  response: SurveyResponse,
  definition: SurveyDefinition,
): Fields {
  const answers =
    response.answers.type === "public"
      ? response.answers.answers.flatMap((a) => {
          if (a.type !== "custom") return [];
          const value = strings(a.value).join("\n");
          const prompt = definition.questions[a.questionIndex]?.prompt ?? "";
          return value ? [{ prompt, value }] : [];
        })
      : [];
  return compact({
    answers,
    links: response.rationale ? [response.rationale.uri] : [],
  });
}

function question(q: Cip179Question): Question {
  const labels = (options: OptionsOrCount) =>
    options.type === "options" ? options.labels : [];
  switch (q.type) {
    case "custom":
    case "numericRange":
      return { prompt: q.prompt, options: [] };
    case "rating":
      return {
        prompt: q.prompt,
        options: [
          ...labels(q.options),
          ...(q.scale.type === "labels" ? q.scale.labels : []),
        ],
      };
    default:
      return { prompt: q.prompt, options: labels(q.options) };
  }
}

/**
 * The texts inside a metadatum, depth first; bytes and integers are not text.
 * An array of strings only is `chunked_text`, one text split at 64 bytes, so
 * its chunks are joined as they are.
 */
function strings(value: Metadatum): string[] {
  if (typeof value === "string") return value ? [value] : [];
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every((v) => typeof v === "string"))
      return strings(value.join(""));
    return value.flatMap(strings);
  }
  if (value instanceof Map)
    return [...value].flatMap(([k, v]) => [...strings(k), ...strings(v)]);
  return [];
}

/** Drops empty strings and empty lists, so an item holds only what was said. */
function compact(fields: Fields): Fields {
  return Object.fromEntries(
    Object.entries(fields).filter(([, v]) =>
      Array.isArray(v) ? v.length > 0 : v !== "",
    ),
  ) as Fields;
}

/**
 * The item as one plain text, the form a classifier is given: one line per
 * field, an option per line under its question.
 */
export function renderFields(fields: Fields): string {
  const lines: string[] = [];
  if (fields.title) lines.push(`Title: ${fields.title}`);
  if (fields.description) lines.push(`Description: ${fields.description}`);
  for (const q of fields.questions ?? []) {
    lines.push(`Question: ${q.prompt}`);
    for (const option of q.options) lines.push(`- ${option}`);
  }
  for (const a of fields.answers ?? [])
    lines.push(`Answer to "${a.prompt}": ${a.value}`);
  for (const link of fields.links ?? []) lines.push(`Link: ${link}`);
  return lines.join("\n");
}
