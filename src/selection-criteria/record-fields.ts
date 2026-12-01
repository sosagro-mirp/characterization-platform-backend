/**
 * Spec 115 — campos de la ficha que un criterio puede evaluar. Funciones
 * puras: no leen la base. Lista cerrada (D115-1); el cargador
 * (`criteria-matrix.service.ts`) arma el `RecordData` de cada unidad.
 */

import type { Answer } from './criteria-evaluator';

export type RecordFieldKey =
  | 'farm.department'
  | 'farm.town'
  | 'farm.crops'
  | 'farm.area'
  | 'farm.altitude'
  | 'farmer.age';

export type RecordFieldCatalog = 'department' | 'town' | 'crop';

export interface RecordFieldDef {
  field: RecordFieldKey;
  label: string;
  level: 'farm' | 'farmer';
  /** Tipo de evaluación (se reutiliza `evaluateCondition`). */
  type: 'single_choice' | 'multiple_choice' | 'numeric';
  unit: string | null;
  /** Catálogo de los operandos; `null` en los numéricos. */
  catalog: RecordFieldCatalog | null;
  /** Datos personales: el criterio que lo use es sensible (D115-6). */
  isSensitive: boolean;
}

const NUMERIC_OPS = ['gt', 'gte', 'lt', 'lte', 'eq', 'between'];

export const RECORD_FIELDS: RecordFieldDef[] = [
  {
    field: 'farm.department',
    label: 'Departamento de la finca',
    level: 'farm',
    type: 'single_choice',
    unit: null,
    catalog: 'department',
    isSensitive: false,
  },
  {
    field: 'farm.town',
    label: 'Municipio de la finca',
    level: 'farm',
    type: 'single_choice',
    unit: null,
    catalog: 'town',
    isSensitive: false,
  },
  {
    field: 'farm.crops',
    label: 'Cultivos activos de la finca',
    level: 'farm',
    type: 'multiple_choice',
    unit: null,
    catalog: 'crop',
    isSensitive: false,
  },
  {
    field: 'farm.area',
    label: 'Área total de la finca',
    level: 'farm',
    type: 'numeric',
    unit: 'ha',
    catalog: null,
    isSensitive: false,
  },
  {
    field: 'farm.altitude',
    label: 'Altitud de la finca',
    level: 'farm',
    type: 'numeric',
    unit: 'm s. n. m.',
    catalog: null,
    isSensitive: false,
  },
  {
    field: 'farmer.age',
    label: 'Edad registrada del productor',
    level: 'farmer',
    type: 'numeric',
    unit: 'años',
    catalog: null,
    isSensitive: true,
  },
];

export interface RecordData {
  departmentId: string | null;
  townId: string | null;
  cropIds: string[];
  area: number | null;
  altitude: number | null;
  age: number | null;
}

export function recordFieldDef(field: string): RecordFieldDef | undefined {
  return RECORD_FIELDS.find((f) => f.field === field);
}

export function operatorsForField(field: string): string[] {
  const def = recordFieldDef(field);
  if (!def) return [];
  switch (def.type) {
    case 'single_choice':
      return ['in', 'not_in'];
    case 'multiple_choice':
      return ['includes_any', 'includes_all', 'excludes_all'];
    default:
      return [...NUMERIC_OPS];
  }
}

const num = (n: number | null): Answer | null =>
  n === null || n === undefined || Number.isNaN(n) ? null : { numericValue: n };

/** Valor de la ficha como `Answer`; `null` si está vacío (→ sin información). */
export function fieldAnswer(field: string, record: RecordData): Answer | null {
  switch (field) {
    case 'farm.department':
      return record.departmentId ? { optionIds: [record.departmentId] } : null;
    case 'farm.town':
      return record.townId ? { optionIds: [record.townId] } : null;
    case 'farm.crops':
      return record.cropIds.length > 0 ? { optionIds: record.cropIds } : null;
    case 'farm.area':
      return num(record.area);
    case 'farm.altitude':
      return num(record.altitude);
    case 'farmer.age':
      return num(record.age);
    default:
      return null;
  }
}
