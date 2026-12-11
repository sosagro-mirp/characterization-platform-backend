import * as ExcelJS from 'exceljs';
import { CORRECTED_FARM_HEADER } from '../responses/corrected-farms';
import {
  addFilteredSheet,
  extendAutoFilters,
} from '../production-units/production-units-export.service';
import type { CriterionStatus, PhaseVerdict } from './criteria-evaluator';

// Spec 113 — libro de criterios. Función pura: arma el libro sin tocar la
// base; `SelectionCriteriaExportService` la usa y registra la exportación.

/** Rellenos ARGB de la matriz (D113-2 y D113-13). */
export const CRITERIA_COLORS = {
  favorable: 'FFC6EFCE',
  parcial: 'FFFFEB9C',
  desfavorable: 'FFFFC7CE',
  sin_informacion: 'FFD9D9D9',
  no_aplica: 'FFF2F2F2',
} as const;

export type Favorability = keyof typeof CRITERIA_COLORS;

export const PHASE_LABEL = {
  preselection: 'Preselección',
  selection: 'Selección',
};
export const KIND_LABEL = { inclusion: 'Inclusión', exclusion: 'Exclusión' };
export const WEIGHT_LABEL = { mandatory: 'Obligatorio', desirable: 'Deseable' };
export const COMBINATION_LABEL = {
  all: 'Todas las condiciones',
  any: 'Alguna condición',
  any_known: 'Alguna, ignorando las sin información',
  fallback: 'Primera con información',
};
export const VERDICT_LABEL: Record<PhaseVerdict, string> = {
  excluida: 'Excluida',
  no_cumple_obligatorios: 'No cumple obligatorios',
  incompleta: 'Incompleta',
  cumple_obligatorios: 'Cumple obligatorios',
  sin_criterios: 'Sin criterios',
};
export const STATUS_LABEL: Record<CriterionStatus, string> = {
  cumple: 'Cumple',
  parcial: 'Parcial',
  no_cumple: 'No cumple',
  sin_informacion: 'Sin información',
  no_aplica: 'No aplica',
};

/**
 * Texto legible de los filtros de la vista. El frontend manda `label` ya
 * redactado; sin él (API directa) se dice que no hay filtros descritos.
 */
export function describeFilters(
  filters: Record<string, unknown> | undefined,
): string {
  const label = filters?.label;
  return typeof label === 'string' && label.trim()
    ? label.trim().slice(0, 500)
    : 'Sin filtros';
}

/**
 * Rótulo y color por favorabilidad: en una exclusión, `cumple` significa que
 * la finca queda excluida (rojo) y `no_cumple`, que no (verde).
 */
export function presentStatus(
  kind: 'inclusion' | 'exclusion',
  status: CriterionStatus,
): { label: string; favorability: Favorability } {
  if (status === 'parcial')
    return { label: 'Parcial', favorability: 'parcial' };
  if (status === 'sin_informacion') {
    return { label: 'Sin información', favorability: 'sin_informacion' };
  }
  if (status === 'no_aplica')
    return { label: 'No aplica', favorability: 'no_aplica' };
  if (kind === 'exclusion') {
    return status === 'cumple'
      ? { label: 'Excluye', favorability: 'desfavorable' }
      : { label: 'No excluye', favorability: 'favorable' };
  }
  return status === 'cumple'
    ? { label: 'Cumple', favorability: 'favorable' }
    : { label: 'No cumple', favorability: 'desfavorable' };
}

export interface WorkbookCriterion {
  criterionId: string;
  name: string;
  description?: string | null;
  phase: 'preselection' | 'selection';
  kind: 'inclusion' | 'exclusion';
  weight: 'mandatory' | 'desirable';
  combination?: keyof typeof COMBINATION_LABEL;
  departments?: string;
  crops?: string;
  version?: number;
  archived: boolean;
  isSensitive: boolean;
  conditions: {
    conditionId: string;
    instrument: string;
    section?: string | null;
    question: string;
    questionType?: string;
    operator: string;
    values: string;
    unit?: string | null;
    quantifier?: string;
    archived?: boolean;
  }[];
}

export interface WorkbookRow {
  farmId: string;
  name: string;
  department: string | null;
  town?: string | null;
  crops?: string | null;
  decision?: string | null;
  results: Record<
    string,
    { effective: CriterionStatus; adjusted: boolean; incomplete: boolean }
  >;
  preselection: string;
  selection: string;
  desirableScore?: string | null;
  /** Spec 118 (D12) — la finca tiene respuestas corregidas tras sincronizar. */
  corrected?: boolean;
}

export interface WorkbookInput {
  criteria: WorkbookCriterion[];
  rows: WorkbookRow[];
  adjustments: {
    farm: string;
    criterion: string;
    auto: CriterionStatus;
    override: CriterionStatus;
    reason: string;
    user?: string;
    date?: Date | string | null;
    stale: boolean;
  }[];
  meta: { user: string; filters: Record<string, unknown> };
}

const fillOf = (argb: string): ExcelJS.Fill => ({
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb },
});

export function buildCriteriaWorkbook(input: WorkbookInput): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  // Los archivados no salen en ninguna hoja.
  const criteria = input.criteria.filter((c) => !c.archived);
  const activeNames = new Set(criteria.map((c) => c.name));

  const list = addFilteredSheet(wb, 'Criterios', [
    'Orden',
    'Nombre',
    'Descripción',
    'Fase',
    'Tipo',
    'Peso',
    'Combinación',
    'Departamentos',
    'Cultivos',
    'Versión',
    'Sensible',
  ]);
  criteria.forEach((c, i) =>
    list.addRow([
      i + 1,
      c.name,
      c.description ?? '',
      PHASE_LABEL[c.phase],
      KIND_LABEL[c.kind],
      WEIGHT_LABEL[c.weight],
      COMBINATION_LABEL[c.combination ?? 'all'],
      c.departments || 'Todos',
      c.crops || 'Todos',
      c.version ?? null,
      c.isSensitive ? 'Sí' : 'No',
    ]),
  );

  const questions = addFilteredSheet(wb, 'Preguntas', [
    'Criterio',
    'Condición',
    'Instrumento',
    'Sección',
    'Pregunta',
    'Tipo',
    'Operador',
    'Valores u opciones',
    'Unidad',
    'Cuantificador',
    'Archivada',
  ]);
  for (const c of criteria) {
    c.conditions.forEach((k, i) =>
      questions.addRow([
        c.name,
        i + 1,
        k.instrument,
        k.section ?? '',
        k.question,
        k.questionType ?? '',
        k.operator,
        k.values,
        k.unit ?? '',
        k.quantifier ?? '',
        k.archived ? 'Sí' : 'No',
      ]),
    );
  }

  const fixed = [
    'Finca',
    'Departamento',
    'Municipio',
    'Cultivos',
    'Decisión (selección)',
    'Preselección',
    'Selección',
    'Puntaje deseables',
    // Spec 118 (D12): con las fijas, para que los criterios sigan al final.
    CORRECTED_FARM_HEADER,
  ];
  const matrix = addFilteredSheet(wb, 'Matriz', [
    ...fixed,
    ...criteria.map((c) => c.name),
  ]);
  for (const row of input.rows) {
    const added = matrix.addRow([
      row.name,
      row.department ?? '',
      row.town ?? '',
      row.crops ?? '',
      row.decision ?? 'Sin decisión',
      row.preselection,
      row.selection,
      row.desirableScore ?? '',
      row.corrected ? 'Sí' : 'No',
      ...criteria.map((c) => {
        const r = row.results[c.criterionId];
        if (!r) return '';
        const { label } = presentStatus(c.kind, r.effective);
        return `${label}${r.adjusted ? ' *' : ''}${r.incomplete ? ' !' : ''}`;
      }),
    ]);
    criteria.forEach((c, i) => {
      const r = row.results[c.criterionId];
      if (!r) return;
      const { favorability } = presentStatus(c.kind, r.effective);
      added.getCell(fixed.length + i + 1).fill = fillOf(
        CRITERIA_COLORS[favorability],
      );
    });
  }

  const adjustments = addFilteredSheet(wb, 'Ajustes', [
    'Finca',
    'Criterio',
    'Automático',
    'Ajuste',
    'Motivo',
    'Usuario',
    'Fecha',
    'Desactualizado',
  ]);
  for (const a of input.adjustments) {
    if (!activeNames.has(a.criterion)) continue;
    adjustments.addRow([
      a.farm,
      a.criterion,
      STATUS_LABEL[a.auto],
      STATUS_LABEL[a.override],
      a.reason,
      a.user ?? '',
      a.date ? new Date(a.date) : null,
      a.stale ? 'Sí' : 'No',
    ]);
  }

  const verdictCounts = (key: 'preselection' | 'selection') =>
    Object.values(VERDICT_LABEL).map(
      (label) =>
        [
          `${key === 'preselection' ? 'Preselección' : 'Selección'} — ${label}`,
          input.rows.filter((r) => r[key] === label).length,
        ] as [string, number],
    );

  const meta = wb.addWorksheet('Metadatos');
  meta.addRows([
    ['Generado', new Date()],
    ['Usuario', input.meta.user],
    ['Filtros de la vista', describeFilters(input.meta.filters)],
    ['Fincas exportadas', input.rows.length],
    ['Criterios vigentes', criteria.length],
    [],
    ['Reglas de evaluación'],
    [
      'Cada condición da Cumple, No cumple, Sin información o No aplica. En «todas» y «alguna» lo desconocido no se convierte en No cumple; en «alguna, ignorando las sin información» y «primera con información» se ignora o se salta a pedido del criterio.',
    ],
    [
      'Se usa la encuesta contable más reciente de cada unidad (productor, finca o cultivo). Si no respondió la pregunta, se usa otra de la misma visita (creada hasta 2 horas antes de la más reciente) que sí la respondiera; si ninguna, queda Sin información. Un No o un 0 es respuesta y no cede ante otra encuesta.',
    ],
    [
      'Campos de la ficha (departamento, municipio, cultivos activos, área, altitud y edad registrada): se leen de la ficha al momento de exportar, sin encuesta ni regla de visita. Si el dato de la ficha está vacío, la condición queda en Sin información, nunca en No cumple; un 0 es un dato.',
    ],
    [
      'Unidades: una respuesta en otra unidad de la misma dimensión (área, tiempo, masa, volumen) se convierte a la unidad del criterio y se avisa; arrobas, cargas, rendimientos, monedas, meses y años no se convierten (Sin información).',
    ],
    [
      'Combinación «todas»: todas cumplen → Cumple; ninguna → No cumple; algunas → Parcial; todas sin dato → Sin información.',
    ],
    ['Combinación «alguna»: alguna cumple → Cumple.'],
    [
      'Combinación «alguna, ignorando las sin información»: alguna cumple → Cumple; si no, alguna no cumple → No cumple; si no → Sin información.',
    ],
    [
      'Combinación «primera con información»: manda la primera condición, en el orden del criterio, que cumple o no cumple; si ninguna → Sin información.',
    ],
    [
      'Fuera de los departamentos o cultivos del criterio → No aplica. En una exclusión, «Excluye» significa que la condición excluyente se cumple.',
    ],
    [],
    ['Precedencia del resumen por fase'],
    ['1. Excluida: algún criterio de exclusión se cumple.'],
    ['2. No cumple obligatorios: algún obligatorio de inclusión no se cumple.'],
    [
      '3. Incompleta: algún obligatorio o exclusión en Parcial o Sin información.',
    ],
    ['4. Cumple obligatorios: todos los obligatorios cumplen o no aplican.'],
    ['5. Sin criterios: la fase no tiene criterios aplicables.'],
    [
      'Puntaje deseables: Cumple = 1, Parcial = 0,5, sobre los deseables aplicables.',
    ],
    [],
    ['Leyenda de colores'],
    ['Favorable (Cumple / No excluye)'],
    ['Parcial'],
    ['Desfavorable (No cumple / Excluye)'],
    ['Sin información'],
    ['No aplica'],
    ['* = ajuste manual; ! = incompleto (alguna condición sin información)'],
    [],
    ['Conteos por veredicto'],
    ...verdictCounts('preselection'),
    ...verdictCounts('selection'),
    [],
    [
      'Los criterios son informativos: no deciden ni bloquean la selección de unidades productivas.',
    ],
  ]);
  const legendStart = meta
    .getColumn(1)
    .values.findIndex((v) => v === 'Favorable (Cumple / No excluye)');
  (
    [
      'favorable',
      'parcial',
      'desfavorable',
      'sin_informacion',
      'no_aplica',
    ] as Favorability[]
  ).forEach((f, i) => {
    meta.getRow(legendStart + i).getCell(1).fill = fillOf(CRITERIA_COLORS[f]);
  });
  meta.getColumn(1).width = 70;
  meta.getColumn(2).width = 30;

  extendAutoFilters(wb);
  return wb;
}
