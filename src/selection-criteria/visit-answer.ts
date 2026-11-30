/**
 * Spec 114 (D114-5/6) — «misma visita»: si la encuesta más reciente no
 * respondió, se recurre a otra de la misma unidad creada hasta 2 horas antes.
 * Puro: no lee la base.
 */

import {
  NUMERIC_OPERATORS,
  OPTION_OPERATORS,
  type Answer,
  type EvalCondition,
} from './criteria-evaluator';

export const VISIT_WINDOW_MS = 2 * 60 * 60 * 1000;

/** Tiene el dato que el operador necesita (un No o un 0 es respuesta). */
export function hasAnswer(
  condition: Pick<EvalCondition, 'questionType' | 'operator'>,
  a: Answer,
): boolean {
  const op = condition.operator;
  if (OPTION_OPERATORS.includes(op)) return (a.optionIds?.length ?? 0) > 0;
  if (NUMERIC_OPERATORS.includes(op)) {
    return (
      a.numericValue !== null &&
      a.numericValue !== undefined &&
      !Number.isNaN(a.numericValue)
    );
  }
  if (op === 'is_true' || op === 'is_false') {
    return a.booleanValue !== null && a.booleanValue !== undefined;
  }
  return (
    (a.textValue ?? '').trim() !== '' ||
    (a.attachmentCount ?? 0) > 0 ||
    (a.optionIds?.length ?? 0) > 0 ||
    (a.numericValue !== null && a.numericValue !== undefined) ||
    (a.booleanValue !== null && a.booleanValue !== undefined)
  );
}

export interface VisitSurvey {
  surveyId: string;
  createdAt: string;
}

export function pickVisitAnswer<S extends VisitSurvey>(
  surveys: S[],
  answerOf: (surveyId: string) => Answer | null,
): { survey: S; answer: Answer | null; sameVisit: boolean } | null {
  if (surveys.length === 0) return null;
  const sorted = [...surveys].sort(
    (x, y) =>
      Date.parse(y.createdAt) - Date.parse(x.createdAt) ||
      y.surveyId.localeCompare(x.surveyId),
  );
  const anchor = sorted[0];
  const anchorTime = Date.parse(anchor.createdAt);
  for (const survey of sorted) {
    if (anchorTime - Date.parse(survey.createdAt) > VISIT_WINDOW_MS) break;
    const answer = answerOf(survey.surveyId);
    if (answer) return { survey, answer, sameVisit: survey !== anchor };
  }
  return { survey: anchor, answer: null, sameVisit: false };
}
