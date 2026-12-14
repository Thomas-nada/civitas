/**
 * Answering as a DRep whose keys never touch a browser: they name their DRep
 * id instead of connecting a wallet, and leave with a metadata file and the
 * cardano-cli commands that publish it.
 */

import { Show, createSignal, type Component } from "solid-js";
import type { Credential, SurveyResponse } from "cip-179";
import { bytesToHex } from "cip-179/domain";
import { Notice } from "cardano-tessera-respond-ui";

import type { Network } from "~/config";
import {
  CLI_METADATA_FILE,
  cliCommands,
  cliMetadata,
} from "~/domain/cliResponse";
import { parseDrepId } from "~/domain/drepId";
import { t } from "~/i18n";
import { CopyButton } from "~/ui/components/CopyButton";
import kit from "~/ui/kit.module.css";
import css from "./cli.module.css";

export const CliDrepEntry: Component<{
  onDrep: (credential: Credential) => void;
}> = (props) => {
  const [text, setText] = createSignal("");
  const [problem, setProblem] = createSignal<string | null>(null);
  const enter = (e: Event): void => {
    e.preventDefault();
    const parsed = parseDrepId(text());
    if (parsed.ok) return props.onDrep(parsed.credential);
    setProblem(
      parsed.why === "script"
        ? t("respond.cliDrepScript")
        : t("respond.cliDrepBad"),
    );
  };
  return (
    <form class={css.entry} onSubmit={enter}>
      <h2 class={css.title}>{t("respond.cliTitle")}</h2>
      <p class={css.text}>{t("respond.cliIntro")}</p>
      <label class={css.field}>
        <span class={kit.label}>{t("respond.cliDrepLabel")}</span>
        <input
          class={kit.field}
          value={text()}
          onInput={(e) => {
            setText(e.currentTarget.value);
            setProblem(null);
          }}
          placeholder="drep1…"
          spellcheck={false}
          autocomplete="off"
        />
      </label>
      <Show when={problem()}>
        {(why) => (
          <p class={css.problem} role="alert">
            {why()}
          </p>
        )}
      </Show>
      <button type="submit" class={kit.button} disabled={text().trim() === ""}>
        {t("respond.cliContinue")}
      </button>
    </form>
  );
};

export const CliPanel: Component<{
  response: SurveyResponse;
  network: Network;
  onEdit: () => void;
}> = (props) => {
  const metadata = () => cliMetadata(props.response);
  const commands = () =>
    cliCommands(
      props.network,
      bytesToHex(
        props.response.credential.type === "key"
          ? props.response.credential.keyHash
          : props.response.credential.scriptHash,
      ),
    );
  const download = (): void => {
    const url = URL.createObjectURL(
      new Blob([metadata()], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = CLI_METADATA_FILE;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <section class={css.panel}>
      <Notice
        tone="muted"
        title={t("respond.cliReadyTitle")}
        body={t("respond.cliReadyBody")}
      />
      <h2 class={css.title}>{t("respond.cliStepFile")}</h2>
      <div class={css.actions}>
        <button class={`${kit.button} ${kit.primary}`} onClick={download}>
          {t("respond.cliDownload", { file: CLI_METADATA_FILE })}
        </button>
        <CopyButton text={metadata()} label={t("respond.cliCopyFile")} />
      </div>
      <h2 class={css.title}>{t("respond.cliStepRun")}</h2>
      <p class={css.text}>{t("respond.cliRunHint")}</p>
      <pre class={css.code}>{commands()}</pre>
      <div class={css.actions}>
        <CopyButton text={commands()} label={t("respond.cliCopyCommands")} />
        <button class={kit.button} onClick={props.onEdit}>
          {t("respond.cliEdit")}
        </button>
      </div>
      <p class={css.text}>{t("respond.cliAfter")}</p>
    </section>
  );
};
