import { describe, expect, it } from "vitest";
import {
  METADATA_LABEL,
  SPEC_VERSION,
  decodePayload,
  type SurveyResponse,
} from "cip-179";

import { cliCommands, cliMetadata } from "./cliResponse";
import { fromDetailedJson } from "./detailedJson";

const response: SurveyResponse = {
  specVersion: SPEC_VERSION,
  surveyRef: { txId: new Uint8Array(32).fill(7), index: 0 },
  role: 2,
  credential: { type: "key", keyHash: new Uint8Array(28).fill(9) },
  answers: {
    type: "public",
    answers: [{ type: "numeric", questionIndex: 1, value: 300n }],
  },
};

describe("cliMetadata", () => {
  it("is a file that reads back as the same response", () => {
    const parsed = fromDetailedJson(cliMetadata(response));
    if ("problem" in parsed) throw new Error(parsed.problem.code);
    const payload = decodePayload(parsed.metadata.get(BigInt(METADATA_LABEL))!);
    expect(payload).toEqual({ type: "responses", responses: [response] });
  });
});

describe("cliCommands", () => {
  it("requires the DRep key and names the network", () => {
    const text = cliCommands("preview", "ab".repeat(28));
    expect(text).toContain(`--required-signer-hash ${"ab".repeat(28)}`);
    expect(text).toContain("--testnet-magic 2");
    expect(text).toContain("--json-metadata-detailed-schema");
    expect(cliCommands("mainnet", "00")).toContain("--mainnet");
  });
});
