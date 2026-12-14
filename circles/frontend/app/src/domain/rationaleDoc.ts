/**
 * A voter's rationale as the document that is hosted and hash-anchored on
 * their response. Imports nothing: the browser hashes these exact bytes and a
 * host's server pins them, so both must build the same text.
 */

/** The longest rationale a host pins, in characters. */
export const RATIONALE_MAX = 20_000;

/** The words of a hosted rationale document, or null when it is not one. */
export function rationaleComment(doc: unknown): string | null {
  const body = (doc as { body?: unknown } | null)?.body;
  const comment = (body as { comment?: unknown } | null | undefined)?.comment;
  return typeof comment === "string" && comment.trim() !== "" ? comment : null;
}

export function rationaleDocument(
  specVersion: number,
  comment: string,
): string {
  return JSON.stringify({
    specVersion,
    kind: "cardano-survey-rationale",
    body: { comment },
  });
}
