/**
 * The terms of use and privacy policy at /terms. English only, whatever the
 * interface language: it is the only version legal review covers.
 */

import type { JSX } from "solid-js";

import { APP_NAME, ORG_NAME } from "~/brand";
import { REPOSITORY_URL } from "~/ui/components/Footer";
import { Show } from "solid-js";

import { Note } from "~/ui/components/Note";
import { usePageTitle } from "~/ui/pageTitle";
import { REPORT_EMAIL } from "~/ui/report";
import kit from "~/ui/kit.module.css";
import css from "./terms.module.css";

/**
 * The operator's details. These are PLACEHOLDERS: the upstream text named the
 * Cardano Foundation, which does not operate this deployment. Replace each one,
 * and have the whole page reviewed, before this site is opened to the public.
 */
const OPERATOR_LEGAL_NAME = "[operator's legal name, to be confirmed]";
const OPERATOR_ADDRESS = "[operator's registered address, to be confirmed]";
const OPERATOR_TERMS_URL: string | null = null;
const OPERATOR_PRIVACY_URL: string | null = null;
const PRIVACY_EMAIL = "privacy@PLACEHOLDER.invalid";
const LEGAL_BASIS = "[data protection law and legal basis, to be confirmed]";
const VERCEL_PRIVACY_URL = "https://vercel.com/legal/privacy-policy";

export default function Terms(): JSX.Element {
  usePageTitle(() => "Terms and privacy");
  return (
    <main class={css.main} lang="en">
      <h1 class={kit.pageTitle}>Terms and privacy</h1>
      <Note kind="warn">
        Draft. These terms were adapted from the upstream project and have not
        yet been reviewed for this website. Operator details in brackets are
        still to be confirmed.
      </Note>
      <div class={css.body}>
        <p>
          {APP_NAME} is a website to create, browse, and answer surveys
          published on the Cardano blockchain, operated by {ORG_NAME} (
          {OPERATOR_LEGAL_NAME}). By using it, you agree to these terms
          <Show when={OPERATOR_TERMS_URL}>
            {(url) => (
              <>
                {" "}
                and to {ORG_NAME}'s general{" "}
                <a class={kit.link} href={url()}>
                  Terms of Use
                </a>
                . Where the two differ, these terms prevail
              </>
            )}
          </Show>
          .
        </p>

        <h2>Terms of use</h2>
        <ul>
          <li>
            <b>Publication.</b> Surveys and responses are published on the
            Cardano blockchain, where anyone can read them and no one, including
            us, can change or remove them. Do not include personal or
            confidential information.
          </li>
          <li>
            <b>Sealed surveys.</b> A sealed response is encrypted only until the
            survey's reveal date. After that, anyone can read it.
          </li>
          <li>
            <b>Your wallet.</b> {APP_NAME} never holds your keys or funds. Your
            wallet signs and submits each transaction, and fees cannot be
            refunded.
          </li>
          <li>
            <b>Content from others.</b> Anyone can publish a survey. We do not
            review surveys, the documents they link to, or their responses
            before they appear, and we do not endorse them.
          </li>
          <li>
            <b>Reporting content.</b> To report content you believe is unlawful,
            use the Report link next to it or write to{" "}
            <a class={kit.link} href={`mailto:${REPORT_EMAIL}`}>
              {REPORT_EMAIL}
            </a>
            . We stop showing content on this website when it is clearly
            unlawful, such as personal data about someone else, content a court
            or authority ordered removed, or illegal material. We do not hide
            content because someone disagrees with it, a decision can be
            reversed, and hidden content remains on the blockchain.
          </li>
          <li>
            <b>Open source and open data.</b> {APP_NAME} is built on Tessera,
            which is open source under the Apache License 2.0,{" "}
            <a class={kit.link} href={REPOSITORY_URL}>
              on GitHub
            </a>
            . Anyone may read, copy, and recompute surveys, responses, and
            results, including with programs through this website's API.
          </li>
          <li>
            <b>No warranty.</b> This website is provided "as is", without
            warranty, and may change or stop at any time. To the extent
            permitted by law, {ORG_NAME} is not liable for any loss arising from
            its use.
          </li>
        </ul>

        <h2>Privacy policy</h2>
        <p>
          {OPERATOR_LEGAL_NAME}, {OPERATOR_ADDRESS}, is responsible for personal
          data processed by this website.
        </p>
        <ul>
          <li>
            <b>No account.</b> We do not ask for your name or email. Your
            settings, drafts, and access tokens are kept in your browser and
            never sent to our server.
          </li>
          <li>
            <b>What is public.</b> Everything you publish, and when. A response
            is linked to the credential of the role you answer as, such as DRep,
            and to the wallet that paid for it. Its content can also identify
            you.
          </li>
          <li>
            <b>Our server.</b> It keeps a copy of public blockchain data. Our
            host,{" "}
            <a class={kit.link} href={VERCEL_PRIVACY_URL}>
              Vercel
            </a>
            , processes your IP address to run and secure the website and keeps
            logs for a few days at most. We use no cookies and no analytics.
          </li>
          <li>
            <b>Other services.</b> Your browser also contacts your wallet, the
            drand network for sealed surveys, IPFS gateways and websites linked
            by surveys, and any service you configure in Settings. They see your
            IP address and apply their own privacy policies.
          </li>
          <li>
            <b>Legal basis.</b> {LEGAL_BASIS}
          </li>
        </ul>

        <h2>Your rights</h2>
        <p>
          For your data protection rights and how to exercise them,
          <Show when={OPERATOR_PRIVACY_URL}>
            {(url) => (
              <>
                {" "}
                see the {ORG_NAME}{" "}
                <a class={kit.link} href={url()}>
                  Privacy Policy
                </a>{" "}
                or
              </>
            )}
          </Show>{" "}
          write to{" "}
          <a class={kit.link} href={`mailto:${PRIVACY_EMAIL}`}>
            {PRIVACY_EMAIL}
          </a>
          . No one can change or remove what is recorded on the blockchain.
        </p>
      </div>
    </main>
  );
}
