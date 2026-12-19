/** Survey screen — results, owner controls, sealed reveal, response breakdown. */

const survey = {
  // Top navigation
  backAll: "All surveys",

  // Question type labels (BASE_TYPE) — composed with type-suffix sub-messages.
  typeCustom: "Custom",
  typeSingleChoice: "Single choice",
  typeMultiSelect: "Multi-select",
  typeRanking: "Ranking",
  typeNumericRange: "Numeric range",
  typePointsAllocation: "Points",
  typeRating: "Rating",

  // Unverified cancellation notice. The leading run is bold (its own <strong>),
  // the rest is plain — kept as two messages so each stays a whole phrase.
  claimedNoticeStrong: "Unverified cancellation claim.",
  claimedNoticeRest:
    "A cancellation referencing this survey was published, but this client couldn't verify it came from the survey owner, so it isn't acted on. Only an owner-signed cancellation invalidates a survey.",

  // Closed survey without a final result yet. Bold lead + plain rest. {hours}
  // is a localized number to the half hour, at least 1.
  settlingNoticeStrong: "Voting has ended; the result is not final yet.",
  settlingNoticeRest:
    "The results below are live and can still change: the last blocks of the survey's end epoch could be replaced. The final result is published once the chain rules that out, in about {hours} h.",
  settlingNoticeRestSoon:
    "The results below are live and can still change: the last blocks of the survey's end epoch could be replaced. The final result is published once the chain rules that out, in less than an hour.",
  finalizingNoticeStrong: "Voting has ended.",
  finalizingNoticeRest:
    "The final result is being prepared. The results below are live until it is published.",

  // Invalid-definition notice (untalliable survey). Bold lead + plain rest.
  invalidNoticeStrong: "Invalid definition.",
  invalidNoticeRest:
    "This survey's on-chain definition doesn't conform to CIP-179 v5 (wrong spec version, or a constraint the spec forbids), so it is untalliable: no results are produced and responding is disabled. The definition stays on-chain for reference.",

  // Not-yet-on-chain notice (stuck optimistic survey). Bold lead + plain rest.
  notOnChainNoticeStrong: "Not yet on-chain.",
  notOnChainNoticeRest:
    "The transaction publishing this survey hasn't been seen in a block for a while; it may not have been accepted by the network. It is only visible in this session; if it never lands, publish it again.",

  // Respond CTA
  respondCta: "Respond to this survey",

  // Owner controls (cancel)
  cancelSubmittedTitle: "Cancellation submitted",
  cancelSubmittedBody:
    "New responses are rejected once it's indexed. The definition stays on-chain for reference.",
  ownerText:
    "You can withdraw it: existing responses stay on-chain, but new ones are rejected.",
  /** Leading strong run of {@link ownerText}. */
  ownerTextStrong: "You own this survey.",
  cancelSurvey: "Cancel survey",
  cancelling: "Cancelling…",
  confirmCancel: "Confirm cancel",
  keep: "Keep",
  switchNetwork: "Switch your wallet to {network} to cancel",

  // Link survey to a governance action (entry to /survey/:key/link)
  linkTitle: "Link this survey to a governance action",
  linkHint:
    "Advertise it from a Conway governance action: Surveys and Polls produces the linked CIP-108 anchor document, and can build and submit an Info Action carrying it.",
  linkCta: "Open the link tool",
  /** {submitEpoch} is a raw epoch number (not translated). */
  linkWindowClosed:
    "The linking window has closed: a matching governance action had to be proposed during epoch {submitEpoch}, and one proposed now would outlive the survey.",

  // Header
  untitledSurvey: "Untitled survey",
  govLinkBadge: "Linked action",
  govLinkAdvertisedFallback: "Advertised by a governance action",
  /** Prose run before the bold action title; the title is appended in JSX. */
  govLinkAdvertisedBy: "Advertised by",
  /** {epoch} is the raw end epoch, shown untranslated. */
  govLinkMeta:
    "survey and vote both close at epoch {epoch} · open to all eligible roles · casting the linked vote is optional",
  // Survey summary card (header): orientation metadata, plus a plain per-role
  // response count — no cross-role percentages, since roles are separate
  // electorates that shouldn't be compared as shares of one whole.
  summaryQuestions: "Questions",
  summaryEligible: "Eligible",
  summaryEnds: "Ends",
  summaryResponses: "Responses",

  // Per-question result widgets
  /** Question chip, e.g. "Q1"; {n} is the 1-based index (data). */
  qLabel: "Q{n}",
  noPrompt: "(no prompt)",
  /** "{n} abstained" — abstention count under a result card. */
  abstained: "{n} abstained",
  // typeLabel suffixes, composed as "{base} · {suffix}".
  typeSuffixResponders: "% of responders",
  typeSuffixFirstPreferences: "first preferences",
  typeSuffixDistribution: "distribution",
  typeSuffixAverageAllocation: "average allocation",
  typeSuffixNumericGrid: "numeric grid",
  typeSuffixLabelledScale: "labelled scale",
  typeSuffixInterpretedOffchain: "interpreted off-chain",
  /** "{base} · {suffix}" join used for every composed type label. */
  typeLabelJoined: "{base} · {suffix}",
  /** Points bar meta: "{avg} pts"; {avg} is preformatted. */
  pointsMeta: "{avg} pts",

  // Histogram card
  histMean: "mean",
  histMedian: "median",

  // Custom card
  /** Free-form answers count label following the value. */
  customCountLabel: "free-form answers · tallied per the external schema",

  // Supplementary detail — recomputed locally, not covered by the tally hash
  derived: "derived locally",
  derivedTitle:
    "Read back from the counted responses in your browser. Unlike the figures above it, this is not part of what the tally artifact's hash commits to.",

  // Empty states
  noResponsesYet: "No responses yet.",

  // Exclusion meta (exclusionMeta)
  exclBeforeSurveyLabel: "Submitted before the survey",
  exclBeforeSurveyHint: "recorded in a block before the survey's own",
  exclAfterDeadlineLabel: "Submitted after the deadline",
  /** {epoch} is the raw end epoch, shown untranslated. */
  exclAfterDeadlineHint: "recorded past end_epoch {epoch}",
  exclInvalidLabel: "Invalid for this survey",
  exclInvalidHint:
    "out-of-constraint answer, ineligible role, or missing required answer",
  exclUnprovenLabel: "Credential proof failed",
  exclUnprovenHint:
    "the response transaction doesn't prove the claimed role credential",
  exclSupersededLabel: "Superseded by a later response",
  exclSupersededHint: "same role + credential · latest-wins",
  exclUndecryptableLabel: "Couldn't be decrypted or decoded",
  exclUndecryptableHint: "malformed or non-conformant payload",

  // Exclusion panel
  exclHeadTitle: "Why responses weren't counted",
  exclHeadNote: "on-chain checks only",
  exclHeadNoteProofs: "on-chain checks + indexer proof verdicts",
  /**
   * Footnote split around a mono "end_epoch <n>" run (untranslatable, literal in
   * JSX): exclFootnote1 is the prose before it, exclFootnote2 the prose after.
   * The Proofs variant renders when the source supplied credential-proof
   * verdicts, so only the snapshot-side checks remain disclaimed.
   */
  exclFootnote1:
    "Excluded responses stay on-chain but aren't tallied. Eligibility checks that need ledger state (role membership re-verified at the",
  exclFootnote2:
    "snapshot, credential proofs) are resolved by an indexer and aren't reflected here.",
  exclFootnoteProofs1:
    "Excluded responses stay on-chain but aren't tallied. Credential proofs shown here are the indexer's verdicts; role membership and voting weights re-verified at the",
  exclFootnoteProofs2:
    "snapshot are resolved at finalization and aren't reflected here.",

  // Circles: a response to an amount-per-option question, drawn as a pie
  circlesTitle: "Circles",
  circlesHint:
    "One circle per response. Each segment is an option's share of that response's total; a bigger circle means a larger total. A plain ring is a total given without a split.",
  /** Followed by the site's name, as a link. */
  circlesExternalTitle: "Fetched from",
  circlesExternalHint:
    "Collected by that site from posts on X, and copied here as it publishes them. These are not responses to this survey. A category this survey does not have is drawn in grey; an empty ring is a post without figures.",
  circleExternalPost: "Source post",
  circleExternalNoNumbers: "No numbers yet",
  circleDetailTitle: "NCL Circle",
  circleDetailBack: "All circles",
  circleDetailMissing: "This circle could not be found.",
  circleDetailDraw: "Draw yours",
  circleRationale: "Rationale",
  circleRationaleUnread:
    "The rationale could not be read or does not match its hash.",
  circleRationaleOpen: "Open the document",
  combinedTitle: "All circles combined",
  combinedHint:
    "Responses to this survey and the circles fetched from other sites, averaged together with one voice per circle. Someone listed on several sites counts once for each. Intersect's baseline is left out.",
  combinedSurveyTitle: "CIP-179 survey responses combined",
  combinedSurveyHint:
    "Only the responses to this survey, averaged with one voice per response.",
  combinedDrepTitle: "DRep-weighted average",
  combinedDrepHint:
    "Only the circles of active DReps, each counted by the ada delegated to it, so a larger DRep moves the average more. A DRep counts once: with the response they signed here, or else their latest circle on another site. The other sites say which authors are DReps; Civitas does not check it.",
  combinedDrepVoices: "DReps counted",
  combinedPower: "Voting power counted",
  combinedMean: "Average total",
  combinedMedian: "Median total",
  combinedVoices: "Circles counted",
  combinedSplit:
    "Average amount per category. Money a circle gives to a category of its own, or does not split, is shown as Other.",
  combinedOther: "Other",
  circleLimits: "Each category takes {min} to {max} ada.",
  circleLimitsOutside:
    "Each category takes {min} to {max} ada. Outside that: {options}. The response cannot be submitted until these are changed.",
  focusTallyTitle: "CIP-179 NCL survey: Option 1 and Option 2 answers",
  combinedHeading: "Aggregated results",
  circlesOthersTitle: "Other circles we are considering",
  circleUnit: "million ada",
  circleOptionChip: "Option {n}",
  circleTrackCategoriesNote: "Prefer not to use categories?",
  circleTrackToTotal: "Share a total only",
  circleTrackTotalNote:
    "You are sharing a total without categories. Amounts per category are the preferred answer.",
  circleTrackToCategories: "Answer with categories",
  tabsLabel: "Sections",
  tabResults: "Results",
  tabSurvey: "Survey",
  tabCircles: "Circles",
  tabGuide: "Guide",
  tabMethod: "How we count",
  combinedHow: "How these figures are calculated",
  methodTitle: "How the two circles are calculated",
  methodWhy:
    "Intersect has said it will revise the 2027 Net Change Limit from what the community and DReps publish, averaging the allocations weighted by DRep voting power. So the results page shows two circles: what everyone who published a circle asked for, and what DReps asked for when each counts by the ada delegated to it. Civitas is a community tool, not Intersect's: these figures are its own reading of public data, not Intersect's calculation.",
  methodPost: "Intersect's post on how it will revise the limit",
  methodAllTitle: "All circles combined",
  methodAll1:
    "Every circle with a total counts once: each response to the on-chain survey and each circle collected from the other sites. Intersect's own 520M circle is the proposal the others answer, so it is left out.",
  methodAll2:
    "The average total is the totals added up and divided by the number of circles. The median total is the middle one: half asked for more, half for less.",
  methodAll3:
    "Someone listed on several sites counts once for each site. The circle shows the average amount per category. Money a circle gives to a category of its own, or does not split, is drawn as Other, so the circle adds up to the average total.",
  methodDrepTitle: "DRep-weighted average",
  methodDrep1:
    "Only active DReps count. Each counts by its voting power: the ada delegated to it, read from the chain through Koios.",
  methodDrep2:
    "A DRep counts once. If they answered the on-chain survey, that response is used, because it is signed with their DRep key. Otherwise their latest circle on another site is used.",
  methodDrep3:
    "The average total is each DRep's total multiplied by its voting power, added up, and divided by all the voting power counted. Each category's amount is averaged the same way, so the circle adds up to the average total.",
  methodDrep4:
    "The median total is the total at which half of the voting power counted has been passed.",
  methodSourcesTitle: "Sources",
  methodSourceSurveyName: "The on-chain survey",
  methodSourceSurvey:
    "responses recorded on Cardano, each signed with the respondent's DRep key.",
  methodSourceCopied:
    "circles its maintainer copies from posts on X, with the DRep each author is, where known.",
  methodSourceForum:
    "circles drawn on the site or copied from posts on X. It marks which DReps it has verified; Civitas counts the unverified ones too.",
  methodSourcesFresh:
    "The other sites are read again every ten minutes, and voting power as often. Intersect does not own or run any of these tools.",
  methodNotesTitle: "Good to know",
  methodNote4:
    "Other tools can show different numbers from the same circles. Each one reads its own set of sites, decides for itself which authors are DReps and which of a DRep's circles to use, reads voting power at its own time, and may sort the money into different categories. Civitas counts the DReps that any of its sources names, so it usually counts more DReps than a single site does.",
  methodNote1:
    "Which authors are DReps is taken from the other sites as they publish it. Civitas does not check it. Only a response to the on-chain survey is proven to come from the DRep.",
  methodNote2:
    "A few large DReps carry most of the voting power counted, so one new circle from a large DRep can move the weighted average by tens of millions.",
  methodNote3:
    "The DReps counted hold a small part of all delegated voting power. Most DReps have not published a circle.",
  guideTitle: "How to respond",
  guideIntro:
    "This survey is for DReps. Pick the way that matches how you hold your DRep key.",
  guideWalletTitle: "With a browser wallet",
  guideWallet1:
    "Press Connect wallet at the top and choose the wallet that holds your DRep key.",
  guideWallet2: "Press Respond to this survey.",
  guideAnswer:
    "Enter an amount in million ada for every category (0 drops a category), and add a rationale if you like.",
  guideWallet4:
    "Press Sign & submit and approve the transaction in your wallet.",
  guideCliTitle: "With keys on the command line",
  guideCli1:
    "Press Respond to this survey, skip Connect wallet, and enter your DRep ID in the box below it.",
  guideScriptTitle: "As a script DRep",
  guideCli3:
    "Press Create file for cardano-cli and download response.json. Keep the file exactly as downloaded. The page also shows these commands with your DRep key hash filled in.",
  guideCliNeeds:
    "You need: cardano-cli with access to the network, a payment address with a few ada and its signing key (payment.skey), and your DRep signing key (drep.skey). The response pays nobody; the only cost is the transaction fee.",
  guideUtxo:
    "Find an output at your payment address to pay the fee, and note it as <TX_IN> in the form txhash#index.",
  guideCliBuild:
    "Build the transaction. <DREP_KEY_HASH> is your DRep key hash; the page fills it in from your DRep ID. Listing it as a required signer is what proves the response is yours.",
  guideCliSign: "Sign with both your payment key and your DRep key.",
  guideSubmit: "Submit.",
  guideCheck:
    "Check: this prints the transaction ID. In an explorer the transaction shows metadata under label 17.",
  guideScriptNeeds:
    "For a DRep that is a native (multi-signature) script. You need: cardano-cli with access to the network, a payment address with a few ada and its signing key (payment.skey), your DRep's script file saved as drep.script, and the signing keys the script requires.",
  guideScriptAddress:
    "Work out the script's own address. cardano-cli only attaches a script that the transaction uses, so the response spends a small output held there.",
  guideScriptFund:
    "Send 2 ada to that address, once. It comes back to you as change in the response.",
  guideScriptUtxo:
    "When that confirms, find the new output and note it as <SCRIPT_TX_IN>. Pick a fresh <TX_IN> at your payment address for the fee.",
  guideScriptBuild:
    "Build the response. Repeat --required-signer-hash once for each key that will sign for the script, enough to satisfy it. <SIGNATURES> is that number of keys plus one for the payment key.",
  guideScriptSign:
    "Sign with the payment key and each of those keys (one --signing-key-file per signer).",
  guideScriptWitness:
    "If the signers are on separate machines instead: each one creates a witness from the same response.tx.raw, and one person assembles them.",
  guideScriptTimelock:
    "A script with time locks also needs matching --invalid-before and --invalid-hereafter in the build command.",
  guideScriptPlutus:
    "A DRep that is a Plutus script cannot respond to this survey.",
  guideAfter:
    "Only responses that reach the chain count. Yours appears here a few minutes after the transaction confirms, and answering again replaces it.",
  circleMine: "My circle",
  circleMineEmpty: "Enter your amounts to draw your circle.",
  circleTotalOnly: "A total without a split.",
  /** Amounts are entered in millions of ada. */
  circleAmount: "{n}M",
  circleCaption: "ADA NCL",
  circleColOption: "Domain",
  circleColAmount: "ADA",
  circleColShare: "Share",
  /** The words of a shared post. */
  circlePost: "My NCL Circle",
  circleShare: "Share",
  circleShareMine: "Share my circle",

  // Individual responses
  individualResponses: "Individual responses",
  /** "Show {n} more ({left} left)" expansion button. */
  showMore: "Show {n} more ({left} left)",

  // Response card
  responseRationaleTitle:
    "Open the voter's rationale document in a new tab (not hash-verified)",
  responseRationale: "rationale",
  responseSealed: "(sealed, not yet revealed)",

  // Results body — counted/excluded/export
  /** "{n} counted" pill. */
  counted: "{n} counted",
  /** "{n} awaiting proof verification" pill (serving tier, undecided verdicts). */
  pendingProofs: "{n} awaiting proof verification",
  /** "{n} excluded" toggle (caret rendered separately). */
  excluded: "{n} excluded",
  exportCsv: "Export CSV",
  incomplete:
    "More label-17 transactions exist on-chain than could be loaded, so this tally may be missing responses.",

  // Final results (artifact view): weighting switch + exports
  /** Segmented-switch label preceding the two weighting options. */
  weightingLabel: "Weighting",
  weightingChain: "Chain-weighted",
  weightingOne: "One vote each",
  exportArtifact: "Export artifact",
  exportVotesCsv: "Export votes (CSV)",
  weightedShowRaw: "View raw responses",
  weightedShowFinal: "Final results",
  /** Per-role section header meta: "{n} counted". */
  weightedCounted: "{n} counted",
  /** Stake-weighted roles: total voting weight behind the counted responses. */
  weightedVotingWeight: "{ada} \u20b3 voting weight",
  /** Turnout against the role's electorate total. */
  weightedTurnout: "{pct}% turnout",
  /** Weighted mean shown on numeric results. */
  /** Bar meta on weighted results: ada weight + responder count. */
  weightedBarMeta: "{ada} \u20b3 \u00b7 {n}",
  weightedCancelledTitle: "Survey cancelled by its owner",
  weightedCancelledBody:
    "An owner-proven cancellation was recorded on-chain in epoch {epoch}; no results are tallied.",
  /**
   * Footer under the final tally; {epoch} end epoch, {provider} weight source,
   * {hash} the artifact content address.
   */
  weightedFootnote:
    "membership & weights read at the end of epoch {epoch} from {provider} \u00b7 independently re-verifiable \u00b7 artifact {hash}",

  // Role filter
  roleFilterLabel: "Tally by role",

  // Sealed results states (SealedStateNotice)
  sealedCancelledTitle: "This survey was cancelled",
  sealedCancelledBody:
    "The owner withdrew it. Any sealed responses stay on-chain but aren't tallied.",
  sealedUnsupportedTitle: "Unsupported drand chain",
  sealedUnsupportedBody:
    "This sealed survey pins a drand chain Surveys and Polls can't decrypt; only quicknet is supported here.",
  sealedTitle: "Answers are sealed",
  /** {n} responses, {date} the reveal date (data). */
  sealedBody:
    "{n} encrypted {responses} collected. They open {date}. No one, not even the owner, can read them until the drand round publishes.",
  /** Singular/plural noun spliced into {responses} of {@link sealedBody}. */
  responseSingular: "response",
  responsePlural: "responses",
  revealingTitle: "Revealing…",
  revealingBody: "Fetching the drand beacon and decrypting responses.",
  revealErrorTitle: "Couldn't reveal",
  sealedRevealableTitle: "Answers can now be revealed",
  /** {date} the reveal date (data), {n} the response count, {responses} noun. */
  sealedRevealableBody:
    "The drand round published on {date}. Revealing decrypts all {n} sealed {responses} in your browser and tallies them.",
  revealAll: "Reveal all responses",

  // Labels-unavailable notice. Body split around three styled inline runs: the
  // mono short ref (data, literal in JSX), the bold {@link labelsBodyAccurate},
  // and the italic {@link labelsBodyIndices}.
  labelsTitle: "Presentation labels unavailable",
  /** Prose before the mono ref; ends with "(" that hugs the ref. */
  labelsBody1: "The off-chain document (",
  /** Prose between the mono ref and the bold run; starts with ")". */
  labelsBody2:
    ") couldn't be fetched or failed its hash check, so titles and option labels can't be shown.",
  labelsBodyAccurate: "Results are still accurate",
  /** Prose between the bold run and the italic "indices". */
  labelsBody3:
    ": every question type, count and constraint is on-chain, and answers reference option",
  labelsBodyIndices: "indices",
  /** Prose after the italic "indices"; starts with ",". */
  labelsBody4: ", which are tallied normally.",

  // Empty / loading / error
  loading: "Loading…",
  notFound: "Survey not found.",
  withheld:
    "This survey is not shown on this website: it was reported and judged unlawful. It remains on the Cardano blockchain.",
  loadError: "Couldn't load from the network. This may be a transient error.",
  retry: "Retry",

  // Reporting, and what this website hides
  reportResponse: "Report",
  reportResponseTitle: "Report this response",
  hiddenResponsesOne:
    "One response is hidden on this website: it was reported and judged unlawful. The final result still counts it.",
  hiddenResponsesMany:
    "{n} responses are hidden on this website: they were reported and judged unlawful. The final result still counts them.",
};

export type Messages = typeof survey;
export default survey;
