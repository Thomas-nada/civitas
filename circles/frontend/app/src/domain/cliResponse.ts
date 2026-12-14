/**
 * A response for someone who signs on the command line: the metadata file
 * cardano-cli attaches, and the commands that build, sign and submit the
 * transaction carrying it.
 */

import { METADATA_LABEL, encodePayload, type SurveyResponse } from "cip-179";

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
 * The response's credential is proven by its key signing the transaction, so
 * the DRep key is a required signer beside the key that pays the fee.
 */
export function cliCommands(network: Network, keyHashHex: string): string {
  const net = NETWORK_FLAG[network];
  return [
    `cardano-cli conway transaction build ${net} \\`,
    `  --tx-in <TX_IN> \\`,
    `  --change-address <PAYMENT_ADDRESS> \\`,
    `  --metadata-json-file ${CLI_METADATA_FILE} \\`,
    `  --json-metadata-detailed-schema \\`,
    `  --required-signer-hash ${keyHashHex} \\`,
    `  --witness-override 2 \\`,
    `  --out-file response.tx.raw`,
    ``,
    `cardano-cli conway transaction sign ${net} \\`,
    `  --tx-body-file response.tx.raw \\`,
    `  --signing-key-file payment.skey \\`,
    `  --signing-key-file drep.skey \\`,
    `  --out-file response.tx.signed`,
    ``,
    `cardano-cli conway transaction submit ${net} \\`,
    `  --tx-file response.tx.signed`,
  ].join("\n");
}
