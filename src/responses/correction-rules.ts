import type { Question } from 'src/questions/entities/question.entity';

/**
 * Spec 118 — reglas puras de qué se puede corregir y con qué campos. Sin
 * acceso a base de datos: se prueban en `correction-rules.spec.ts`.
 */

/** Tipos multimedia: no se corrigen (D3). */
export const MULTIMEDIA_TYPES: ReadonlySet<string> = new Set([
  'image',
  'voice_recording',
  'document',
  'video',
]);

/** `systemField` de identidad del productor: siguen el camino del spec 68 (D3). */
export const IDENTITY_SYSTEM_FIELDS: ReadonlySet<string> = new Set([
  'farmer.name',
  'farmer.documentId',
  'farmer.documentType',
  'farmer.isRespondent',
  'farmer.producerName',
  'farmer.producerDocumentId',
]);

export interface CorrectionInput {
  textValue?: string | null;
  numericValue?: number | null;
  booleanValue?: boolean | null;
  optionId?: string | null;
  optionIds?: string[] | null;
}

export interface NormalizedAnswer {
  optionIds: string[];
  textValue: string | null;
  numericValue: number | null;
  booleanValue: boolean | null;
}

/** Motivo por el que la pregunta no admite corrección, o `null` si la admite. */
export function notCorrectableReason(
  question: Pick<Question, 'type' | 'systemField' | 'archivedAt'>,
): string | null {
  if (question.archivedAt) return 'La pregunta está archivada.';
  const type = question.type?.name ?? '';
  if (MULTIMEDIA_TYPES.has(type)) {
    return 'Las preguntas multimedia no se corrigen.';
  }
  if (
    question.systemField &&
    IDENTITY_SYSTEM_FIELDS.has(question.systemField)
  ) {
    return 'Los datos de identidad del productor no se corrigen por aquí.';
  }
  return null;
}

type Field = keyof CorrectionInput;

/** Campos que cada tipo admite; los demás se rechazan. `textValue` en las de selección es el de «Otros». */
const ALLOWED: Record<string, Field[]> = {
  open_text: ['textValue'],
  numeric: ['numericValue'],
  yes_no: ['booleanValue'],
  single_choice: ['optionId', 'textValue'],
  likert: ['optionId'],
  compliance: ['optionId'],
  multiple_choice: ['optionIds', 'textValue'],
  numeric_with_unit: ['numericValue', 'optionId'],
};

const REQUIRED: Record<string, Field[]> = {
  open_text: ['textValue'],
  numeric: ['numericValue'],
  yes_no: ['booleanValue'],
  single_choice: ['optionId'],
  likert: ['optionId'],
  compliance: ['optionId'],
  multiple_choice: ['optionIds'],
  numeric_with_unit: ['numericValue', 'optionId'],
};

/**
 * Valida que `input` traiga exactamente los campos del tipo y lo normaliza.
 * Las opciones (existencia, pertenencia, archivado) se validan aparte, con la
 * base de datos.
 */
export function normalizeAnswer(
  typeName: string,
  input: CorrectionInput,
): { ok: true; answer: NormalizedAnswer } | { ok: false; message: string } {
  const allowed = ALLOWED[typeName];
  if (!allowed) {
    return {
      ok: false,
      message: `Tipo de pregunta no corregible: ${typeName}`,
    };
  }
  const fields: Field[] = [
    'textValue',
    'numericValue',
    'booleanValue',
    'optionId',
    'optionIds',
  ];
  const present = fields.filter(
    (f) => input[f] !== undefined && input[f] !== null,
  );
  const extra = present.filter((f) => !allowed.includes(f));
  if (extra.length > 0) {
    return {
      ok: false,
      message: `Una pregunta ${typeName} no admite: ${extra.join(', ')}`,
    };
  }
  const missing = REQUIRED[typeName].filter((f) => !present.includes(f));
  if (missing.length > 0) {
    return { ok: false, message: `Falta el valor: ${missing.join(', ')}` };
  }

  if (typeName === 'multiple_choice' && (input.optionIds?.length ?? 0) === 0) {
    return { ok: false, message: 'Selecciona al menos una opción' };
  }

  const text = input.textValue?.trim() ?? '';
  if (present.includes('textValue') && text === '') {
    return { ok: false, message: 'El texto no puede estar vacío' };
  }
  if (typeName === 'numeric' || typeName === 'numeric_with_unit') {
    if (!Number.isFinite(input.numericValue)) {
      return { ok: false, message: 'El número no es válido' };
    }
  }

  return {
    ok: true,
    answer: {
      optionIds: input.optionIds ?? (input.optionId ? [input.optionId] : []),
      textValue: present.includes('textValue') ? text : null,
      numericValue: input.numericValue ?? null,
      booleanValue: input.booleanValue ?? null,
    },
  };
}
