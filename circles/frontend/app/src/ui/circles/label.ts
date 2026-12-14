/**
 * A question's short label. Where a survey's two questions are two ways to
 * answer, each is an option, not a question.
 */

import type { SurveyDefinition } from "cip-179";

import { hasTracks } from "~/domain/circle";
import { t } from "~/i18n";

export const questionChip = (def: SurveyDefinition, index: number): string =>
  t(hasTracks(def) ? "survey.circleOptionChip" : "survey.qLabel", {
    n: index + 1,
  });
