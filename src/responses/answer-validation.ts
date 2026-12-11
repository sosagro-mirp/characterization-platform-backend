import type { OptionQuestion } from 'src/options-question/entities/option-question.entity';
import type { Question } from 'src/questions/entities/question.entity';

/**
 * Validaciones de una respuesta compartidas por el batch (`ResponsesService`) y
 * por la corrección (spec 118). Devuelven el mensaje del problema, o `null` si
 * la respuesta es válida: cada camino decide con qué excepción y código lo
 * reporta, sin que cambie el mensaje que ya veían los clientes del batch.
 */

export const NUMERIC_WITH_UNIT_MESSAGE =
  'numeric_with_unit questions require both numericValue and optionId';
export const OPTION_NOT_OF_QUESTION_MESSAGE =
  'Option does not belong to the provided question';

/** `numeric_with_unit` exige el número y la unidad (una opción de la pregunta). */
export function checkNumericWithUnit(
  question: Pick<Question, 'type'>,
  numericValue: number | null | undefined,
  optionId: string | null | undefined,
): string | null {
  if (
    question.type?.name === 'numeric_with_unit' &&
    (numericValue === undefined || numericValue === null || !optionId)
  ) {
    return NUMERIC_WITH_UNIT_MESSAGE;
  }
  return null;
}

/** La opción debe ser de la pregunta que se responde. */
export function checkOptionBelongs(
  option: Pick<OptionQuestion, 'question'>,
  question: Pick<Question, 'questionId'>,
): string | null {
  return option.question.questionId === question.questionId
    ? null
    : OPTION_NOT_OF_QUESTION_MESSAGE;
}
