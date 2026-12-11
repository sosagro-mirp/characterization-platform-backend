import type { Question } from 'src/questions/entities/question.entity';
import { normalizeAnswer, notCorrectableReason } from './correction-rules';

const q = (over: { type?: string; systemField?: string; archivedAt?: Date }) =>
  ({
    type: { name: over.type ?? 'open_text' },
    systemField: over.systemField,
    archivedAt: over.archivedAt,
  }) as unknown as Question;

describe('notCorrectableReason (D3)', () => {
  it.each(['image', 'voice_recording', 'document', 'video'])(
    'multimedia %s',
    (type) => {
      expect(notCorrectableReason(q({ type }))).not.toBeNull();
    },
  );

  it.each([
    'farmer.name',
    'farmer.documentId',
    'farmer.documentType',
    'farmer.isRespondent',
    'farmer.producerName',
    'farmer.producerDocumentId',
  ])('identidad %s', (systemField) => {
    expect(notCorrectableReason(q({ systemField }))).not.toBeNull();
  });

  it('archivada', () => {
    expect(notCorrectableReason(q({ archivedAt: new Date() }))).not.toBeNull();
  });

  it('una edad o una pregunta común sí se corrigen', () => {
    expect(notCorrectableReason(q({ systemField: 'farmer.age' }))).toBeNull();
    expect(notCorrectableReason(q({ type: 'numeric' }))).toBeNull();
  });
});

describe('normalizeAnswer', () => {
  it('open_text recorta y rechaza el vacío', () => {
    expect(normalizeAnswer('open_text', { textValue: '  hola ' })).toEqual({
      ok: true,
      answer: {
        optionIds: [],
        textValue: 'hola',
        numericValue: null,
        booleanValue: null,
      },
    });
    expect(normalizeAnswer('open_text', { textValue: '   ' }).ok).toBe(false);
  });

  it('yes_no acepta false', () => {
    const res = normalizeAnswer('yes_no', { booleanValue: false });
    expect(res.ok && res.answer.booleanValue).toBe(false);
  });

  it('rechaza un campo que el tipo no admite', () => {
    expect(normalizeAnswer('yes_no', { textValue: 'sí' }).ok).toBe(false);
    expect(
      normalizeAnswer('likert', { optionId: 'a', textValue: 'x' }).ok,
    ).toBe(false);
  });

  it('exige el valor del tipo', () => {
    expect(normalizeAnswer('yes_no', {}).ok).toBe(false);
    expect(normalizeAnswer('numeric_with_unit', { numericValue: 3 }).ok).toBe(
      false,
    );
    expect(normalizeAnswer('multiple_choice', { optionIds: [] }).ok).toBe(
      false,
    );
  });

  it('selección admite el texto de «Otros»', () => {
    const res = normalizeAnswer('single_choice', {
      optionId: 'o',
      textValue: 'Plátano',
    });
    expect(res.ok && res.answer).toMatchObject({
      optionIds: ['o'],
      textValue: 'Plátano',
    });
  });

  it('numeric_with_unit lleva número y unidad', () => {
    const res = normalizeAnswer('numeric_with_unit', {
      numericValue: 0,
      optionId: 'u',
    });
    expect(res.ok && res.answer).toMatchObject({
      optionIds: ['u'],
      numericValue: 0,
    });
  });

  it('un tipo desconocido no se corrige', () => {
    expect(normalizeAnswer('video', { textValue: 'x' }).ok).toBe(false);
  });
});
