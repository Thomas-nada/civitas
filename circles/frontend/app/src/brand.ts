import { envNetwork, type Network } from "~/config";

/**
 * The deployment's branding, in one place. This app is a rebranded build of
 * Tessera (https://github.com/cardano-foundation/Tessera, Apache-2.0).
 */

/** The product name, shown in the header, the tab title and interface text. */
export const APP_NAME = "Surveys and Polls";

/** The organization operating this deployment, shown beside the name. */
export const ORG_NAME = "Civitas";

/**
 * The one survey this deployment is about, by network. Where a network names
 * one, the site is that survey: its page is the home page, and the survey
 * list, survey creation and every other survey are unreachable. A network
 * without an entry serves every survey.
 */
const FOCUS_SURVEY: Partial<Record<Network, string>> = {
  preview: "347b7c3db48a74e26d7a1c3e7ee909f603cd7facf6aab26af0657380bff81012:0",
  mainnet: "afa7f6784d86596ab6b08893ec3642271bf9542ef43e4955e8b7d649ba0b9b93:0",
};

export const focusSurvey = (): string | undefined => FOCUS_SURVEY[envNetwork()];
