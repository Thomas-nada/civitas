/**
 * Respond screen — answer a survey (public or sealed), with optional Pro
 * rationale.
 *
 * The answering UI itself is `respond-ui`'s, shared with the `<tessera-respond>`
 * widget, and so is its wording: this namespace *is* `respond-core`'s `respond`
 * catalog, plus the strings for what only the app does (wallet, network,
 * IPFS pinning, submit progress, navigation) and the two the app says
 * differently because it has a wallet to name.
 */

import { enMessages } from "cardano-tessera-respond-core";

const respond = {
  ...enMessages.respond,

  // --- Shared strings the app words differently (it has a wallet) ---------
  ineligibleLead:
    "It's open only to the roles below, and your connected wallet can't claim any of them here. Here's what each one means:",
  notClaimable: " Not claimable in a browser wallet.",

  // --- Top-level navigation / progress ------------------------------------
  respondLabel: "Respond",
  backToResults: "Back to results",
  submitting: "Submitting…",
  pinningRationale: "Pinning rationale…",

  // --- Submit progress steps ----------------------------------------------
  stepPin: "Pinning rationale to IPFS",
  stepEncrypt: "Timelock-encrypting your answers",
  stepSubmit: "Signing & submitting the transaction",
  progressTitleSealed: "Sealing your response",
  progressTitlePublic: "Submitting your response",

  // --- Manual rationale validation problems -------------------------------
  ratProblemUriRequired: "Rationale: document URI is required.",
  ratProblemHashBytes: "Rationale: hash must be 32 bytes (64 hex chars).",
  ratProblemHashHex: "Rationale: hash is not valid hex.",

  // --- Answers restored from an earlier visit ----------------------------
  restoredAnswers: "Restored your unsent answers.",
  discardRestored: "Discard",

  // --- Unverified cancellation claim --------------------------------------
  cancelClaimLead: "Unverified cancellation claim.",
  cancelClaimBody:
    "A cancellation for this survey was published but couldn't be verified as the owner's, so it's ignored. You can still respond.",

  // --- Invalid definition (the widget never renders one) ------------------
  untalliableTitle: "This survey's definition is invalid",
  untalliableBody:
    "Its on-chain definition doesn't conform to CIP-179 v5 (wrong spec version, or a constraint the spec forbids), so it is untalliable and no conformant reader counts it. Responding would waste a fee, so submission is disabled.",

  // --- Connect prompt ------------------------------------------------------
  /** The browser tab's name; {title} is the survey's. */
  pageTitle: "Respond: {title}",
  cliTitle: "DRep with keys on the command line, or a script DRep?",
  cliIntro:
    "Answer here without a wallet: enter your DRep ID, fill in the survey, and you get a metadata file and the cardano-cli commands to sign and submit it yourself. Your keys never leave your machine.",
  cliDrepLabel: "DRep ID",
  cliDrepBad:
    "That is not a DRep ID. Paste it as drep1… (key or script) or as the 56-character key hash.",
  cliContinue: "Answer without a wallet",
  cliCreate: "Create file for cardano-cli",
  cliReadyTitle: "Your response is ready to sign",
  cliReadyBody:
    "Nothing has been submitted yet. It counts once the transaction below is on chain, signed by your DRep key.",
  cliStepFile: "1. Save the metadata file",
  cliDownload: "Download {file}",
  cliCopyFile: "Copy file contents",
  cliStepRun: "2. Build, sign and submit",
  cliRunHint:
    "Run these next to the file. Replace <TX_IN> and <PAYMENT_ADDRESS> with a UTxO and address that pay the fee, and point the key files at your payment and DRep signing keys.",
  cliCopyCommands: "Copy commands",
  cliEdit: "Edit answers",
  cliAfter:
    "Once the transaction is confirmed, your circle appears on the survey page within a few minutes.",
  cliReadyBodyScript:
    "Nothing has been submitted yet. It counts once the transaction below is on chain, carrying your DRep's native script and signed by enough of its keys.",
  cliRunHintScript:
    "A script DRep proves itself by its native script being part of the transaction. cardano-cli only attaches a script the transaction uses, so first send a little ada to the script's own address (the first command writes it to a file), then spend that output as <SCRIPT_TX_IN>. Save your DRep's native script as drep.script. Repeat --required-signer-hash and --signing-key-file for each key the script needs, and set <SIGNATURES> to that number plus one for the payment key. <TX_IN> and <PAYMENT_ADDRESS> pay the fee. A Plutus-script DRep cannot answer this way.",
  connectTitle: "Connect a wallet to respond",
  connectBody:
    "Use the Connect wallet button in the header. Eligibility is checked against your wallet's credentials. You can read the survey and its results without connecting.",

  // --- Vote deadline --------------------------------------------------------
  deadlinePassed:
    "Voting closed while this page was open: a response submitted now would be excluded from the tally.",
  /** {m} is the number of minutes left before responses stop counting. */
  deadlineSoon:
    "Voting closes in about {m} min. Submit now, or your response may miss the deadline.",

  // --- Labels-absent banner -----------------------------------------------
  labelsAbsentTitle: "Presentation labels unavailable",
  /** Wraps an inline short-ref span and a bold "You can still respond" clause. */
  labelsAbsentTextBefore: "The off-chain document (",
  labelsAbsentTextMid:
    ") couldn't be fetched or failed its hash check, so option labels are shown as indices. ",
  labelsAbsentCanRespond: "You can still respond",
  labelsAbsentTextAfter:
    ": your answer references option indices, validated and tallied normally.",

  // --- Rationale section ---------------------------------------------------
  /** Followed by a styled (off-chain, hash-anchored) hint span. */
  ratToggle: "Add a rationale",
  ratToggleHint: "Optional, published with your response",
  technicalDetails: "Technical details",
  technicalDetailsHint: "Survey ref, on-chain payload",
  ratSourceLabel: "Rationale source",
  ratModeWrite: "Write & pin",
  ratModeManual: "Paste anchor",
  ratDocUri: "Document URI",
  ratDocUriPlaceholder: "ipfs://… or https://…",
  ratHashLabel: "Hash (blake2b-256, hex)",
  ratHashPlaceholder: "64 hex characters",
  ratManualHint:
    "Host the document yourself; the hash makes it tamper-evident.",
  ratCount: "{used} / {max} characters",
  ratWriteLabel: "Rationale",
  ratWritePlaceholder: "Why you answered this way…",
  /** Wraps an inline link reading "Settings" (ratSettingsLink). */
  ratNoPinningBefore: "No IPFS provider is configured. Add a token in",
  ratSettingsLink: "Settings",
  ratNoPinningAfter: "to pin from here, or switch to “Paste anchor”.",
  /** {org} is the site that hosts the text, shown verbatim. */
  ratHostHint:
    "On submit, {org} publishes this text on IPFS and links it from your response. It is public and cannot be removed afterwards. Informational only; it never affects validation or tallies.",
  ratHostFailed: "The rationale could not be hosted.",
  ratWriteHint:
    "On submit, this is pinned to your IPFS providers and anchored (URI + blake2b-256 hash) on your response. Informational only; it never affects validation or tallies.",

  // --- Submit bar ----------------------------------------------------------
  /** {network} is a chain name, shown verbatim. */
  switchNetwork: "Switch your wallet to {network} to submit",

  // --- Submitted panel -----------------------------------------------------
  submittedTitle: "Response submitted",
  submittedText:
    "Your response was published under metadata label 17. It may take a few moments to appear in the tally as the indexer catches up.",
  viewResults: "View results",

  // --- Empty / loading / error --------------------------------------------
  loading: "Loading…",
  notFound: "Survey not found.",
  withheld:
    "This survey is not shown on this website: it was reported and judged unlawful. It remains on the Cardano blockchain.",
  loadError: "Couldn't load from the network. This may be a transient error.",
  retry: "Retry",
};

export type Messages = typeof respond;
export default respond;
