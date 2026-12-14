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

const lines = (command: readonly string[]): string => command.join(" \\\n  ");

/** Each command of the procedure, for a key or a native-script credential. */
export interface CliSteps {
  /** Script only: the address that holds the output the response spends. */
  address?: string;
  build: string;
  sign: string;
  submit: string;
}

/**
 * A key credential is proven by that key being a required signer. A script
 * credential is proven by its native script sitting in the witness set,
 * satisfied by the required signers; cardano-cli only attaches a script the
 * transaction uses, so the transaction spends an output held at the script's
 * own address.
 */
export function cliSteps(
  network: Network,
  type: Credential["type"],
  keyHash = "<DREP_KEY_HASH>",
): CliSteps {
  const net = NETWORK_FLAG[network];
  const byScript = type === "script";
  return {
    ...(byScript && {
      address: lines([
        `cardano-cli conway address build ${net}`,
        `--payment-script-file drep.script`,
        `--out-file drep-script.addr`,
      ]),
    }),
    build: lines([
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
        : [`--required-signer-hash ${keyHash}`, `--witness-override 2`]),
      `--out-file response.tx.raw`,
    ]),
    sign: lines([
      `cardano-cli conway transaction sign ${net}`,
      `--tx-body-file response.tx.raw`,
      `--signing-key-file payment.skey`,
      `--signing-key-file ${byScript ? "signer.skey" : "drep.skey"}`,
      `--out-file response.tx.signed`,
    ]),
    submit: lines([
      `cardano-cli conway transaction submit ${net}`,
      `--tx-file response.tx.signed`,
    ]),
  };
}

export function cliCommands(network: Network, credential: Credential): string {
  const steps =
    credential.type === "key"
      ? cliSteps(network, "key", bytesToHex(credential.keyHash))
      : cliSteps(network, "script");
  return [steps.address, steps.build, steps.sign, steps.submit]
    .filter((command) => command !== undefined)
    .join("\n\n");
}

/** The commands around the procedure: finding outputs, funding, checking. */
export function cliHelpers(network: Network) {
  const net = NETWORK_FLAG[network];
  return {
    utxo: `cardano-cli conway query utxo ${net} --address <PAYMENT_ADDRESS>`,
    scriptUtxo: `cardano-cli conway query utxo ${net} --address "$(cat drep-script.addr)"`,
    fund: [
      lines([
        `cardano-cli conway transaction build ${net}`,
        `--tx-in <TX_IN>`,
        `--tx-out "$(cat drep-script.addr)+2000000"`,
        `--change-address <PAYMENT_ADDRESS>`,
        `--out-file fund.tx.raw`,
      ]),
      lines([
        `cardano-cli conway transaction sign ${net}`,
        `--tx-body-file fund.tx.raw`,
        `--signing-key-file payment.skey`,
        `--out-file fund.tx.signed`,
      ]),
      lines([
        `cardano-cli conway transaction submit ${net}`,
        `--tx-file fund.tx.signed`,
      ]),
    ].join("\n\n"),
    witness: [
      lines([
        `cardano-cli conway transaction witness ${net}`,
        `--tx-body-file response.tx.raw`,
        `--signing-key-file signer.skey`,
        `--out-file signer.witness`,
      ]),
      lines([
        `cardano-cli conway transaction assemble`,
        `--tx-body-file response.tx.raw`,
        `--witness-file payment.witness`,
        `--witness-file signer1.witness`,
        `--witness-file signer2.witness`,
        `--out-file response.tx.signed`,
      ]),
    ].join("\n\n"),
    txid: `cardano-cli conway transaction txid --tx-file response.tx.signed`,
  };
}
