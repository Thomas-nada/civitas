/**
 * A voter's rationale as the document that is hosted and hash-anchored on
 * their response. Imports nothing: the browser hashes these exact bytes and a
 * host's server pins them, so both must build the same text.
 */

/** The longest rationale a host pins, in characters. */
export const RATIONALE_MAX = 8000;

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
