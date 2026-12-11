import type { DataSource } from 'typeorm';

/**
 * Spec 118 (D12) — marca «corregida» de las exportaciones. Solo lectura.
 */

/** Fincas con al menos una encuesta que tuvo una respuesta corregida. */
export async function farmsWithCorrections(
  dataSource: DataSource,
  farmIds: string[],
): Promise<Set<string>> {
  if (farmIds.length === 0) return new Set();
  const rows = await dataSource.query<{ farm_id: string }[]>(
    `SELECT DISTINCT farm_id FROM surveys
      WHERE farm_id = ANY($1::uuid[]) AND correction_revision > 0`,
    [farmIds],
  );
  return new Set(rows.map((r) => r.farm_id));
}

/** `encuesta|pregunta` de cada respuesta corregida en las encuestas dadas. */
export async function correctedQuestionKeys(
  dataSource: DataSource,
  surveyIds: string[],
): Promise<Set<string>> {
  if (surveyIds.length === 0) return new Set();
  const rows = await dataSource.query<
    { survey_id: string; question_id: string }[]
  >(
    `SELECT DISTINCT survey_id, question_id FROM response_correction_events
      WHERE survey_id = ANY($1::uuid[])`,
    [surveyIds],
  );
  return new Set(rows.map((r) => `${r.survey_id}|${r.question_id}`));
}

export const CORRECTED_FARM_HEADER = 'Con respuestas corregidas';
export const CORRECTED_QUESTIONS_HEADER = 'Respuestas corregidas';
