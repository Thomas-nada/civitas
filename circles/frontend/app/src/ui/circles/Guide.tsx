/** How to answer the survey, for each kind of DRep, on the survey's own page. */

import { For, Show, type Component } from "solid-js";

import { envNetwork } from "~/config";
import { cliHelpers, cliSteps } from "~/domain/cliResponse";
import { t, type MsgKey } from "~/i18n";
import css from "./circles.module.css";

interface Step {
  text: MsgKey;
  code?: string | undefined;
}
interface Way {
  title: MsgKey;
  needs?: MsgKey;
  steps: readonly Step[];
  notes?: readonly MsgKey[];
}

const ways = (): readonly Way[] => {
  const network = envNetwork();
  const key = cliSteps(network, "key");
  const script = cliSteps(network, "script");
  const help = cliHelpers(network);
  const file: readonly Step[] = [
    { text: "survey.guideCli1" },
    { text: "survey.guideAnswer" },
    { text: "survey.guideCli3" },
  ];
  const check: Step = { text: "survey.guideCheck", code: help.txid };
  return [
    {
      title: "survey.guideWalletTitle",
      steps: [
        { text: "survey.guideWallet1" },
        { text: "survey.guideWallet2" },
        { text: "survey.guideAnswer" },
        { text: "survey.guideWallet4" },
      ],
    },
    {
      title: "survey.guideCliTitle",
      needs: "survey.guideCliNeeds",
      steps: [
        ...file,
        { text: "survey.guideUtxo", code: help.utxo },
        { text: "survey.guideCliBuild", code: key.build },
        { text: "survey.guideCliSign", code: key.sign },
        { text: "survey.guideSubmit", code: key.submit },
        check,
      ],
    },
    {
      title: "survey.guideScriptTitle",
      needs: "survey.guideScriptNeeds",
      steps: [
        ...file,
        { text: "survey.guideScriptAddress", code: script.address },
        { text: "survey.guideScriptFund", code: help.fund },
        { text: "survey.guideScriptUtxo", code: help.scriptUtxo },
        { text: "survey.guideScriptBuild", code: script.build },
        { text: "survey.guideScriptSign", code: script.sign },
        { text: "survey.guideScriptWitness", code: help.witness },
        { text: "survey.guideSubmit", code: script.submit },
        check,
      ],
      notes: ["survey.guideScriptTimelock", "survey.guideScriptPlutus"],
    },
  ];
};

export const Guide: Component = () => (
  <section class={css.guide} aria-labelledby="guide-title">
    <h2 class={css.heading} id="guide-title">
      {t("survey.guideTitle")}
    </h2>
    <p class={css.hint}>{t("survey.guideIntro")}</p>
    <For each={ways()}>
      {(way) => (
        <details open>
          <summary>{t(way.title)}</summary>
          <Show when={way.needs}>
            {(needs) => <p class={css.guideNote}>{t(needs())}</p>}
          </Show>
          <ol>
            <For each={way.steps}>
              {(step) => (
                <li>
                  {t(step.text)}
                  <Show when={step.code}>
                    <pre class={css.guideCode}>{step.code}</pre>
                  </Show>
                </li>
              )}
            </For>
          </ol>
          <For each={way.notes}>
            {(note) => <p class={css.guideNote}>{t(note)}</p>}
          </For>
        </details>
      )}
    </For>
    <p class={css.guideNote}>{t("survey.guideAfter")}</p>
  </section>
);
