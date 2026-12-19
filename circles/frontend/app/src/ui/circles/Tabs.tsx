/**
 * The focused survey's page as five tabs, the open one named in the address
 * so each can be linked to.
 */

import type { Component } from "solid-js";
import { useSearchParams } from "@solidjs/router";

import { focusSurvey } from "~/brand";
import { t } from "~/i18n";
import { SegmentedToggle } from "~/ui/components/SegmentedToggle";

const TABS = ["results", "survey", "circles", "guide", "method"] as const;
export type SurveyTab = (typeof TABS)[number];

const LABEL = {
  results: "survey.tabResults",
  survey: "survey.tabSurvey",
  circles: "survey.tabCircles",
  guide: "survey.tabGuide",
  method: "survey.tabMethod",
} as const;

/** The open tab, or undefined where the page is not tabbed: it shows it all. */
export function useSurveyTab(): () => SurveyTab | undefined {
  const [query] = useSearchParams();
  return () => {
    if (!focusSurvey()) return undefined;
    const named = TABS.find((tab) => tab === query.tab);
    return named ?? "results";
  };
}

export const SurveyTabs: Component = () => {
  const tab = useSurveyTab();
  const [, setQuery] = useSearchParams();
  return (
    <SegmentedToggle
      ariaLabel={t("survey.tabsLabel")}
      value={tab() ?? "results"}
      onChange={(next) =>
        setQuery({ tab: next === "results" ? undefined : next })
      }
      options={TABS.map((value) => ({ value, label: t(LABEL[value]) }))}
      fontSize={14}
      buttonPadding="8px 18px"
      wrapStyle={{ "margin-top": "22px" }}
    />
  );
};
