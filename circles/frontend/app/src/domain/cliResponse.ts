/**
 * A response for someone who signs on the command line: the metadata file
 * cardano-cli attaches, and the commands that build, sign and submit the
 * transaction carrying it.
 */

import {
  METADATA_LABEL,
  encodePayload,
  type Credential,
  type SurveyResponse,
} from "cip-179";
import { bytesToHex } from "cip-179/domain";

import type { Network } from "~/config";
import { toDetailedJson } from "./detailedJson";

export const CLI_METADATA_FILE = "response.json";

export function cliMetadata(response: SurveyResponse): string {
  return toDetailedJson(
    new Map([
      [
        BigInt(METADATA_LABEL),
        encodePayload({ type: "responses", responses: [response] }),
      ],
    ]),
  );
}

const NETWORK_FLAG: Record<Network, string> = {
  mainnet: "--mainnet",
  preprod: "--testnet-magic 1",
  preview: "--testnet-magic 2",
};

/**
 * A key credential is proven by that key being a required signer. A script
 * credential is proven by its native script sitting in the witness set,
 * satisfied by the required signers; cardano-cli only attaches a script the
 * transaction uses, so the transaction spends an output held at the script's
 * own address.
 */
export function cliCommands(network: Network, credential: Credential): string {
  const net = NETWORK_FLAG[network];
  const byScript = credential.type === "script";
  const address = [
    `cardano-cli conway address build ${net}`,
    `--payment-script-file drep.script`,
    `--out-file drep-script.addr`,
  ];
  const build = [
    `cardano-cli conway transaction build ${net}`,
    `--tx-in <TX_IN>`,
    ...(byScript
      ? [`--tx-in <SCRIPT_TX_IN>`, `--tx-in-script-file drep.script`]
      : []),
    `--change-address <PAYMENT_ADDRESS>`,
    `--metadata-json-file ${CLI_METADATA_FILE}`,
    `--json-metadata-detailed-schema`,
    ...(byScript
      ? [
          `--required-signer-hash <SIGNER_KEY_HASH>`,
          `--witness-override <SIGNATURES>`,
        ]
      : [
          `--required-signer-hash ${bytesToHex(credential.keyHash)}`,
          `--witness-override 2`,
        ]),
    `--out-file response.tx.raw`,
  ];
  const sign = [
    `cardano-cli conway transaction sign ${net}`,
    `--tx-body-file response.tx.raw`,
    `--signing-key-file payment.skey`,
    `--signing-key-file ${byScript ? "signer.skey" : "drep.skey"}`,
    `--out-file response.tx.signed`,
  ];
  const submit = [
    `cardano-cli conway transaction submit ${net}`,
    `--tx-file response.tx.signed`,
  ];
  return [...(byScript ? [address] : []), build, sign, submit]
    .map((command) => command.join(" \\\n  "))
    .join("\n\n");
}
