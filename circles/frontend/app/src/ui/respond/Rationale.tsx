import {
  Show,
  createSignal,
  type Accessor,
  type Component,
  type Setter,
} from "solid-js";
import { A } from "@solidjs/router";
import { SPEC_VERSION, type ContentAnchor } from "cip-179";
import { blake2b256 } from "cip-179/content";
import { hexToBytes } from "cip-179/domain";

import { ORG_NAME } from "~/brand";
import { appBase, envHostPins } from "~/config";
import { RATIONALE_MAX, rationaleDocument } from "~/domain/rationaleDoc";
import { useApp } from "~/state";
import { IPFS_PROVIDERS } from "~/enrichment/providers";
import { Disclosure } from "~/ui/components/Disclosure";
import { SegmentedToggle } from "~/ui/components/SegmentedToggle";
import { n, t } from "~/i18n";
import kit from "~/ui/kit.module.css";
import body from "./body.module.css";
import css from "./respond.module.css";

/** How the voter supplies the document: write it here, or paste one already hosted. */
export type RationaleMode = "write" | "manual";

/** Everything the voter set in the section, as a reload restores it. */
export type RationaleInputs = {
  readonly on: boolean;
  readonly mode: RationaleMode;
  readonly text: string;
  readonly uri: string;
  readonly hash: string;
};

/** A parsed pasted anchor, or every reason it could not be parsed. */
export type ManualAnchor =
  | { readonly ok: true; readonly anchor: ContentAnchor | undefined }
  | { readonly ok: false; readonly problems: readonly string[] };

export type Rationale = {
  readonly on: Accessor<boolean>;
  readonly setOn: Setter<boolean>;
  readonly mode: Accessor<RationaleMode>;
  readonly setMode: Setter<RationaleMode>;
  readonly text: Accessor<string>;
  readonly setText: Setter<string>;
  readonly uri: Accessor<string>;
  readonly setUri: Setter<string>;
  readonly hash: Accessor<string>;
  readonly setHash: Setter<string>;
  readonly inputs: Accessor<RationaleInputs>;
  /** Back to how a first visit shows the section. */
  readonly reset: () => void;
  /**
   * Whether the site hosts the written text itself. Then writing is the only
   * way in: no providers to configure, no anchor to paste.
   */
  readonly hosted: boolean;
  /** Whether any IPFS provider is configured, so writing can actually pin. */
  readonly hasPinning: Accessor<boolean>;
  /** Whether submitting will pin — an extra, network-bound step before signing. */
  readonly willPin: Accessor<boolean>;
  /**
   * The pasted anchor as the submit path needs it: validated, with its problems
   * reported rather than thrown. Pure — {@link preview} is the same read for a
   * memo, but silent, and a caller must not need both.
   */
  readonly parseManual: () => ManualAnchor;
  /** The anchor to show in the Pro preview: only a fully valid pasted one. */
  readonly preview: Accessor<ContentAnchor | undefined>;
  /**
   * The anchor to submit: pins the written text (uploading it), or passes the
   * already-parsed pasted one through. Throws if pinning fails.
   */
  readonly resolve: (
    manual: ContentAnchor | undefined,
  ) => Promise<ContentAnchor | undefined>;
};

/**
 * Optional voter rationale: an off-chain document, hash-anchored on the
 * response (CIP-179 key 5). Purely informational — no effect on validation or
 * tallies. Either *write* it, and it is pinned (by the site when it hosts
 * rationales, otherwise to your own IPFS providers) and the anchor filled in,
 * or *paste* an already-hosted URI and its hash.
 */
export function createRationale(kept?: RationaleInputs): Rationale {
  const app = useApp();

  const hosted = envHostPins();
  const hasPinning = (): boolean =>
    hosted || IPFS_PROVIDERS.some((p) => app.ipfsTokens[p.id]?.trim());
  const initialMode = (): RationaleMode => (hasPinning() ? "write" : "manual");
  const [on, setOn] = createSignal(kept?.on ?? false);
  const [chosenMode, setMode] = createSignal<RationaleMode>(
    kept?.mode ?? initialMode(),
  );
  const mode = (): RationaleMode => (hosted ? "write" : chosenMode());
  const [text, setText] = createSignal(kept?.text ?? "");
  const [uri, setUri] = createSignal(kept?.uri ?? "");
  const [hash, setHash] = createSignal(kept?.hash ?? "");

  /** Whether a pasted anchor is what this submission would carry. */
  const pasting = (): boolean => on() && mode() === "manual";

  return {
    on,
    setOn,
    mode,
    setMode,
    text,
    setText,
    uri,
    setUri,
    hash,
    setHash,
    inputs: () => ({
      on: on(),
      mode: mode(),
      text: text(),
      uri: uri(),
      hash: hash(),
    }),
    reset: () => {
      setOn(false);
      setMode(initialMode());
      setText("");
      setUri("");
      setHash("");
    },
    hosted,
    hasPinning,
    willPin: () => on() && mode() === "write" && text().trim() !== "",

    parseManual: () => {
      if (!pasting()) return { ok: true, anchor: undefined };
      const u = uri().trim();
      const problems: string[] = [];
      if (u === "") problems.push(t("respond.ratProblemUriRequired"));
      let bytes: Uint8Array | null = null;
      try {
        const b = hexToBytes(hash().trim());
        if (b.length !== 32) problems.push(t("respond.ratProblemHashBytes"));
        else bytes = b;
      } catch {
        problems.push(t("respond.ratProblemHashHex"));
      }
      return problems.length > 0 || !bytes
        ? { ok: false, problems }
        : { ok: true, anchor: { uri: u, hash: bytes } };
    },

    preview: () => {
      if (!pasting()) return undefined;
      const u = uri().trim();
      if (u === "") return undefined;
      try {
        const bytes = hexToBytes(hash().trim());
        return bytes.length === 32 ? { uri: u, hash: bytes } : undefined;
      } catch {
        return undefined;
      }
    },

    resolve: async (manual) => {
      if (!on()) return undefined;
      if (mode() === "manual") return manual;
      const body = text().trim();
      if (body === "") return undefined;
      const bytes = new TextEncoder().encode(
        rationaleDocument(SPEC_VERSION, body),
      );
      if (hosted) {
        const res = await fetch(`${appBase()}/pin-rationale`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ specVersion: SPEC_VERSION, comment: body }),
        });
        const answer = (await res.json().catch(() => ({}))) as {
          uri?: string;
          error?: string;
        };
        if (!res.ok || !answer.uri)
          throw new Error(answer.error ?? t("respond.ratHostFailed"));
        return { uri: answer.uri, hash: blake2b256(bytes) };
      }
      const { pinBytes } = await import("~/enrichment/pin");
      const pinned = await pinBytes(
        bytes,
        "rationale.json",
        "application/json",
        app.ipfsTokens,
      );
      return { uri: pinned.uri, hash: pinned.hash };
    },
  };
}

/**
 * The section that drives it. One call site, so it takes the state whole rather
 * than restating its fields as props.
 */
/** Open is attached: closing the disclosure leaves the rationale out. */
export const RationaleSection: Component<{ r: Rationale }> = (props) => (
  <Disclosure
    class={css.section}
    summary={t("respond.ratToggle")}
    hint={t("respond.ratToggleHint")}
    open={props.r.on()}
    onToggle={props.r.setOn}
  >
    <div class={css.ratBody}>
      <Show when={!props.r.hosted}>
        <SegmentedToggle
          ariaLabel={t("respond.ratSourceLabel")}
          wrapStyle={{ "align-self": "flex-start" }}
          value={props.r.mode()}
          onChange={props.r.setMode}
          options={[
            { value: "write", label: t("respond.ratModeWrite") },
            { value: "manual", label: t("respond.ratModeManual") },
          ]}
        />
      </Show>

      <Show
        when={props.r.mode() === "write"}
        fallback={
          <>
            <label class={css.ratField}>
              <span class={kit.fieldLabel}>{t("respond.ratDocUri")}</span>
              <input
                type="text"
                value={props.r.uri()}
                placeholder={t("respond.ratDocUriPlaceholder")}
                onInput={(e) => props.r.setUri(e.currentTarget.value)}
                class={`${kit.field} ${css.code}`}
              />
            </label>
            <label class={css.ratField}>
              <span class={kit.fieldLabel}>{t("respond.ratHashLabel")}</span>
              <input
                type="text"
                value={props.r.hash()}
                placeholder={t("respond.ratHashPlaceholder")}
                onInput={(e) => props.r.setHash(e.currentTarget.value)}
                class={`${kit.field} ${css.code}`}
              />
            </label>
            <p class={body.ratHint}>{t("respond.ratManualHint")}</p>
          </>
        }
      >
        <label class={css.ratField}>
          <span class={kit.fieldLabel}>{t("respond.ratWriteLabel")}</span>
          <textarea
            value={props.r.text()}
            rows={8}
            maxLength={RATIONALE_MAX}
            placeholder={t("respond.ratWritePlaceholder")}
            onInput={(e) => props.r.setText(e.currentTarget.value)}
            class={kit.field}
          />
          <span class={body.ratCount} aria-live="off">
            {t("respond.ratCount", {
              used: n(props.r.text().length),
              max: n(RATIONALE_MAX),
            })}
          </span>
        </label>
        <Show
          when={props.r.hasPinning()}
          fallback={
            <p class={css.ratWarn}>
              {t("respond.ratNoPinningBefore")}{" "}
              <A href="/settings" class={kit.link}>
                {t("respond.ratSettingsLink")}
              </A>{" "}
              {t("respond.ratNoPinningAfter")}
            </p>
          }
        >
          <p class={body.ratHint}>
            {props.r.hosted
              ? t("respond.ratHostHint", { org: ORG_NAME })
              : t("respond.ratWriteHint")}
          </p>
        </Show>
      </Show>
    </div>
  </Disclosure>
);
