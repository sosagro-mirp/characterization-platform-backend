/**
 * Spec 113 — evaluador de criterios de selección. Funciones puras: no leen ni
 * escriben en la base. Reglas en
 * `spec/113_criterios_seleccion_unidades_productivas.md`, "Reglas de negocio".
 *
 * El evaluador no resuelve qué encuesta ni qué unidad corresponde: recibe, por
 * condición, la respuesta ya resuelta de cada unidad (productor, finca o
 * cultivo), o `null` si la unidad no la tiene. Eso es del cargador
 * (`criteria-matrix.service.ts`).
 *
 * Lógica de tres valores (Kleene) en `all` y `any`: lo desconocido no se
 * convierte en falso. Los modos `any_known` y `fallback` (spec 114) sí
 * ignoran o saltan lo desconocido, a pedido del criterio.
 */

import { unitFactor } from './unit-table';

export type Tri = 'cumple' | 'no_cumple' | 'sin_informacion' | 'no_aplica';
export type CriterionStatus = Tri | 'parcial';
export type CriterionCombinationMode = 'all' | 'any' | 'any_known' | 'fallback';

export const CRITERION_STATUSES: CriterionStatus[] = [
  'cumple',
  'parcial',
  'no_cumple',
  'sin_informacion',
  'no_aplica',
];

export interface Answer {
  optionIds?: string[];
  numericValue?: number | null;
  unitOptionId?: string | null;
  /** Texto de la unidad respondida (spec 114, conversión). */
  unitText?: string | null;
  booleanValue?: boolean | null;
  textValue?: string | null;
  attachmentCount?: number;
}

export interface EvalCondition {
  conditionId: string;
  questionType: string;
  operator: string;
  optionIds?: string[];
  unitOptionIds?: string[];
  /** Textos de las unidades aceptadas, en el orden de `unitOptionIds`. */
  unitTexts?: string[];
  value?: number | null;
  valueTo?: number | null;
  quantifier: 'any' | 'all';
}

export interface ConditionResult {
  result: Tri;
  warnings: string[];
}

export interface EvalCriterion {
  criterionId: string;
  phase: 'preselection' | 'selection';
  kind: 'inclusion' | 'exclusion';
  weight: 'mandatory' | 'desirable';
  combination: CriterionCombinationMode;
  departmentIds: string[];
  cropIds: string[];
  conditions: EvalCondition[];
}

export interface FarmScope {
  departmentId: string | null;
  cropIds: string[];
}

export interface CriterionResult {
  status: CriterionStatus;
  incomplete: boolean;
  warnings: string[];
  conditions: (ConditionResult & { conditionId: string })[];
}

export type PhaseVerdict =
  | 'excluida'
  | 'no_cumple_obligatorios'
  | 'incompleta'
  | 'cumple_obligatorios'
  | 'sin_criterios';

export interface PhaseSummary {
  verdict: PhaseVerdict;
  mandatoryMet: number;
  mandatoryTotal: number;
  desirableScore: number;
  desirableMax: number;
  /** Exclusiones que se cumplen (la finca queda excluida por ellas). */
  excludedBy: string[];
  /** Obligatorios de inclusión que no se cumplen. */
  failedCriteria: string[];
  /** Obligatorios o exclusiones en `parcial` o `sin_informacion`. */
  pendingCriteria: string[];
}

/** Operadores admitidos por tipo de pregunta; `answered` vale para todos. */
export const OPERATORS_BY_TYPE: Record<string, string[]> = {
  single_choice: ['in', 'not_in'],
  likert: ['in', 'not_in'],
  compliance: ['in', 'not_in'],
  multiple_choice: ['includes_any', 'includes_all', 'excludes_all'],
  numeric: ['gt', 'gte', 'lt', 'lte', 'eq', 'between'],
  numeric_with_unit: ['gt', 'gte', 'lt', 'lte', 'eq', 'between'],
  yes_no: ['is_true', 'is_false'],
};

export function operatorsFor(questionType: string): string[] {
  return [...(OPERATORS_BY_TYPE[questionType] ?? []), 'answered'];
}

export const OPTION_OPERATORS = [
  'in',
  'not_in',
  'includes_any',
  'includes_all',
  'excludes_all',
];
export const NUMERIC_OPERATORS = ['gt', 'gte', 'lt', 'lte', 'eq', 'between'];

/** Resultado de una unidad (sin `no_aplica`: la unidad existe). */
function evaluateAnswer(
  c: EvalCondition,
  a: Answer | null,
  warnings: Set<string>,
): Exclude<Tri, 'no_aplica'> {
  if (a === null) return 'sin_informacion';
  const verdict = (ok: boolean) => (ok ? 'cumple' : 'no_cumple');

  if (c.operator === 'answered') {
    const hasText = (a.textValue ?? '').trim() !== '';
    return verdict(
      hasText ||
        (a.attachmentCount ?? 0) > 0 ||
        (a.optionIds?.length ?? 0) > 0 ||
        (a.numericValue !== null && a.numericValue !== undefined) ||
        (a.booleanValue !== null && a.booleanValue !== undefined),
    );
  }

  if (OPTION_OPERATORS.includes(c.operator)) {
    const chosen = a.optionIds ?? [];
    if (chosen.length === 0) return 'sin_informacion';
    const expected = c.optionIds ?? [];
    switch (c.operator) {
      case 'in':
      case 'includes_any':
        return verdict(chosen.some((o) => expected.includes(o)));
      case 'not_in':
      case 'excludes_all':
        return verdict(!chosen.some((o) => expected.includes(o)));
      case 'includes_all':
        return verdict(expected.every((o) => chosen.includes(o)));
    }
  }

  if (NUMERIC_OPERATORS.includes(c.operator)) {
    const n = a.numericValue;
    if (n === null || n === undefined || Number.isNaN(n)) {
      return 'sin_informacion';
    }
    let converted = false;
    let value = n;
    if (c.questionType === 'numeric_with_unit') {
      const accepted = c.unitOptionIds ?? [];
      if (accepted.length === 0) {
        // La condición tenía unidades y ninguna existe ya.
        warnings.add('unidad_distinta');
        return 'sin_informacion';
      }
      if (!a.unitOptionId) {
        warnings.add('sin_unidad');
        return 'sin_informacion';
      }
      if (!accepted.includes(a.unitOptionId)) {
        const from = a.unitText ? unitFactor(a.unitText) : null;
        const refs = (c.unitTexts ?? []).map((t) => unitFactor(t));
        if (!from || refs.every((r) => r === null)) {
          warnings.add('unidad_distinta');
          return 'sin_informacion';
        }
        const ref = refs[0];
        if (
          refs.length < accepted.length ||
          refs.some(
            (r) =>
              r === null ||
              ref === null ||
              r.dimension !== ref.dimension ||
              r.factor !== ref.factor,
          )
        ) {
          warnings.add('unidad_ambigua');
          return 'sin_informacion';
        }
        if (from.dimension !== ref!.dimension) {
          warnings.add('unidad_distinta');
          return 'sin_informacion';
        }
        if (from.factor !== ref!.factor) {
          value = (n * from.factor) / ref!.factor;
          converted = true;
          warnings.add('unidad_convertida');
        }
      }
    }
    const v = c.value ?? 0;
    const to = c.valueTo ?? v;
    // Tolerancia relativa solo tras convertir (10 000 m² son exactamente 1 ha).
    const near = (x: number, y: number) =>
      converted && Math.abs(x - y) <= 1e-9 * Math.max(Math.abs(x), Math.abs(y));
    switch (c.operator) {
      case 'gt':
        return verdict(value > v && !near(value, v));
      case 'gte':
        return verdict(value >= v || near(value, v));
      case 'lt':
        return verdict(value < v && !near(value, v));
      case 'lte':
        return verdict(value <= v || near(value, v));
      case 'eq':
        return verdict(value === v || near(value, v));
      case 'between':
        return verdict(
          (value >= v || near(value, v)) && (value <= to || near(value, to)),
        );
    }
  }

  if (c.operator === 'is_true' || c.operator === 'is_false') {
    if (a.booleanValue === null || a.booleanValue === undefined) {
      return 'sin_informacion';
    }
    return verdict(a.booleanValue === (c.operator === 'is_true'));
  }

  warnings.add('operador_desconocido');
  return 'sin_informacion';
}

/** `units` = una respuesta por unidad evaluada; `[]` = sin unidades aplicables. */
export function evaluateCondition(
  condition: EvalCondition,
  units: (Answer | null)[],
): ConditionResult {
  if (units.length === 0) return { result: 'no_aplica', warnings: [] };
  const warnings = new Set<string>();
  const results = units.map((u) => evaluateAnswer(condition, u, warnings));
  const has = (t: Tri) => results.includes(t as never);
  let result: Tri;
  if (condition.quantifier === 'all') {
    result = has('no_cumple')
      ? 'no_cumple'
      : has('sin_informacion')
        ? 'sin_informacion'
        : 'cumple';
  } else {
    result = has('cumple')
      ? 'cumple'
      : has('sin_informacion')
        ? 'sin_informacion'
        : 'no_cumple';
  }
  return { result, warnings: [...warnings] };
}

export function combineConditions(
  combination: CriterionCombinationMode,
  results: Tri[],
): CriterionStatus {
  const applicable = results.filter((r) => r !== 'no_aplica');
  const n = applicable.length;
  if (n === 0) return 'no_aplica';
  if (combination === 'fallback') {
    return applicable.find((r) => r !== 'sin_informacion') ?? 'sin_informacion';
  }
  const c = applicable.filter((r) => r === 'cumple').length;
  const u = applicable.filter((r) => r === 'sin_informacion').length;
  if (combination === 'any_known') {
    if (c > 0) return 'cumple';
    if (n - u > 0) return 'no_cumple';
    return 'sin_informacion';
  }
  if (combination === 'any') {
    if (c > 0) return 'cumple';
    if (u > 0) return 'sin_informacion';
    return 'no_cumple';
  }
  if (u === n) return 'sin_informacion';
  if (c === n) return 'cumple';
  if (c === 0) return 'no_cumple';
  return 'parcial';
}

/** Por qué la finca queda fuera del ámbito del criterio, o `null` si está dentro. */
export function outOfScope(
  criterion: Pick<EvalCriterion, 'departmentIds' | 'cropIds'>,
  farm: FarmScope,
): { warning?: string } | null {
  if (criterion.departmentIds.length > 0) {
    if (farm.departmentId === null)
      return { warning: 'finca_sin_departamento' };
    if (!criterion.departmentIds.includes(farm.departmentId)) return {};
  }
  if (criterion.cropIds.length > 0) {
    if (farm.cropIds.length === 0) return { warning: 'finca_sin_cultivos' };
    if (!farm.cropIds.some((c) => criterion.cropIds.includes(c))) return {};
  }
  return null;
}

export function evaluateCriterion(
  criterion: EvalCriterion,
  farm: FarmScope,
  unitsByCondition: Record<string, (Answer | null)[]>,
): CriterionResult {
  const out = outOfScope(criterion, farm);
  if (out) {
    return {
      status: 'no_aplica',
      incomplete: false,
      warnings: out.warning ? [out.warning] : [],
      conditions: criterion.conditions.map((c) => ({
        conditionId: c.conditionId,
        result: 'no_aplica',
        warnings: [],
      })),
    };
  }
  const conditions = criterion.conditions.map((c) => ({
    conditionId: c.conditionId,
    ...evaluateCondition(c, unitsByCondition[c.conditionId] ?? []),
  }));
  const status = combineConditions(
    criterion.combination,
    conditions.map((c) => c.result),
  );
  return {
    status,
    // En `fallback` una fuente de respaldo sin dato no deja incompleta a la finca.
    incomplete:
      criterion.combination === 'fallback'
        ? status === 'sin_informacion'
        : conditions.some((c) => c.result === 'sin_informacion'),
    warnings: [],
    conditions,
  };
}

/**
 * Resumen de una fase con los resultados efectivos. Precedencia: Excluida >
 * No cumple obligatorios > Incompleta > Cumple obligatorios; los deseables
 * suman un puntaje aparte (cumple = 1, parcial = 0,5).
 */
export function summarizePhase(
  results: {
    criterion: Pick<EvalCriterion, 'criterionId' | 'kind' | 'weight'>;
    effective: CriterionStatus;
  }[],
): PhaseSummary {
  const applicable = results.filter((r) => r.effective !== 'no_aplica');
  const exclusions = applicable.filter((r) => r.criterion.kind === 'exclusion');
  const mandatory = applicable.filter(
    (r) =>
      r.criterion.kind === 'inclusion' && r.criterion.weight === 'mandatory',
  );
  const desirable = applicable.filter(
    (r) =>
      r.criterion.kind === 'inclusion' && r.criterion.weight === 'desirable',
  );
  const unresolved = (s: CriterionStatus) =>
    s === 'parcial' || s === 'sin_informacion';

  const excludedBy = exclusions
    .filter((r) => r.effective === 'cumple')
    .map((r) => r.criterion.criterionId);
  const failedCriteria = mandatory
    .filter((r) => r.effective === 'no_cumple')
    .map((r) => r.criterion.criterionId);
  const pendingCriteria = [...mandatory, ...exclusions]
    .filter((r) => unresolved(r.effective))
    .map((r) => r.criterion.criterionId);

  let verdict: PhaseVerdict;
  if (applicable.length === 0) verdict = 'sin_criterios';
  else if (excludedBy.length > 0) verdict = 'excluida';
  else if (failedCriteria.length > 0) verdict = 'no_cumple_obligatorios';
  else if (pendingCriteria.length > 0) verdict = 'incompleta';
  else verdict = 'cumple_obligatorios';

  const desirableScore = desirable.reduce(
    (sum, r) =>
      sum +
      (r.effective === 'cumple' ? 1 : r.effective === 'parcial' ? 0.5 : 0),
    0,
  );

  return {
    verdict,
    mandatoryMet: mandatory.filter((r) => r.effective === 'cumple').length,
    mandatoryTotal: mandatory.length,
    desirableScore,
    desirableMax: desirable.length,
    excludedBy,
    failedCriteria,
    pendingCriteria,
  };
}

/** Un ajuste queda desactualizado si cambió el automático o la versión del criterio. */
export function isOverrideStale(
  override: { autoStatusAtOverride: CriterionStatus; criterionVersion: number },
  current: { autoStatus: CriterionStatus; criterionVersion: number },
): boolean {
  return (
    override.autoStatusAtOverride !== current.autoStatus ||
    override.criterionVersion !== current.criterionVersion
  );
}
