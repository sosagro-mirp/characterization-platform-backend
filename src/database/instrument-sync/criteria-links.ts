import { EntityManager } from 'typeorm';
import { InstrumentManifest } from './types';

/**
 * Spec 113 — `selection_criterion_condition_questions.question_id` es RESTRICT
 * hacia `questions`: los vínculos se quitan mientras `snapshot()` reemplaza las
 * preguntas y se restauran por UUID al final. Los criterios no se tocan.
 */
export interface SavedCriterionLink {
  condition_id: string;
  question_id: string;
  sort_order: number;
  criterion_name: string;
  /** Opciones y unidades de la condición: arreglos sin FK. */
  option_ids: string[];
}

/** Bloquea la edición de criterios hasta el fin de la transacción y los lee. */
export async function lockAndSaveCriterionLinks(
  manager: EntityManager,
): Promise<SavedCriterionLink[]> {
  const exists = await manager.query<{ t: string | null }[]>(
    `SELECT to_regclass('public.selection_criterion_condition_questions') AS t`,
  );
  if (!exists[0]?.t) return [];
  await manager.query(
    `LOCK TABLE selection_criteria, selection_criterion_conditions,
       selection_criterion_condition_questions IN SHARE ROW EXCLUSIVE MODE`,
  );
  return manager.query<SavedCriterionLink[]>(
    `SELECT l.condition_id, l.question_id, l.sort_order,
            c.name AS criterion_name,
            k.option_ids || k.unit_option_ids AS option_ids
       FROM selection_criterion_condition_questions l
       JOIN selection_criterion_conditions k ON k.condition_id = l.condition_id
       JOIN selection_criteria c ON c.criterion_id = k.criterion_id`,
  );
}

/**
 * Se llama antes de borrar nada: un criterio (también archivado) que use una
 * pregunta u opción ausente del manifiesto quedaría roto, así que se aborta.
 */
export function assertCriterionLinksResolvable(
  links: SavedCriterionLink[],
  manifest: InstrumentManifest,
): void {
  const questions = new Set<string>();
  /** Opción → pregunta a la que pertenece en el manifiesto. */
  const optionQuestion = new Map<string, string>();
  for (const instrument of manifest.instruments) {
    for (const section of instrument.sections) {
      for (const question of section.questions) {
        questions.add(question.questionId);
        for (const option of question.options) {
          optionQuestion.set(option.optionId, question.questionId);
        }
      }
    }
  }
  const conditionQuestions = new Map<string, Set<string>>();
  for (const l of links) {
    const set = conditionQuestions.get(l.condition_id) ?? new Set<string>();
    conditionQuestions.set(l.condition_id, set.add(l.question_id));
  }
  // Cada opción debe seguir en alguna de las preguntas de su condición.
  const misplaced = (l: SavedCriterionLink, optionId: string) => {
    const owner = optionQuestion.get(optionId);
    return !owner || !conditionQuestions.get(l.condition_id)!.has(owner);
  };
  const broken = links.filter(
    (l) =>
      !questions.has(l.question_id) ||
      l.option_ids.some((id) => misplaced(l, id)),
  );
  if (broken.length === 0) return;
  const names = [...new Set(broken.map((l) => `«${l.criterion_name}»`))];
  throw new Error(
    'El manifiesto no trae preguntas u opciones que usan estos criterios de selección: ' +
      `${names.join(', ')}. No se borró nada; corregir los criterios antes de continuar.`,
  );
}

export async function clearCriterionLinks(
  manager: EntityManager,
  links: SavedCriterionLink[],
): Promise<void> {
  for (const l of links) {
    await manager.query(
      `DELETE FROM selection_criterion_condition_questions
        WHERE condition_id = $1 AND question_id = $2`,
      [l.condition_id, l.question_id],
    );
  }
}

export async function restoreCriterionLinks(
  manager: EntityManager,
  links: SavedCriterionLink[],
): Promise<void> {
  for (const l of links) {
    await manager.query(
      `INSERT INTO selection_criterion_condition_questions
         (condition_id, question_id, sort_order) VALUES ($1, $2, $3)`,
      [l.condition_id, l.question_id, l.sort_order],
    );
  }
}
