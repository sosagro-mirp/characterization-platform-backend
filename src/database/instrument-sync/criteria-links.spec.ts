import { DataSource } from 'typeorm';
import { SavedCriterionLink } from './criteria-links';
import { snapshot } from './snapshot';
import { InstrumentManifest } from './types';

const link: SavedCriterionLink = {
  condition_id: 'k1',
  question_id: 'q1',
  sort_order: 2,
  criterion_name: 'Energía eléctrica',
  option_ids: ['o1'],
};

const manifest = (questionId: string, optionId: string) =>
  ({
    formatVersion: 1,
    exportedAt: '2026-11-30T00:00:00.000Z',
    instruments: [
      {
        instrumentId: 'i1',
        actorTypes: [],
        sections: [
          {
            sectionId: 's1',
            questions: [{ questionId, options: [{ optionId }] }],
          },
        ],
      },
    ],
  }) as unknown as InstrumentManifest;

/** Destino con un criterio; registra toda escritura en orden. */
function fakeDs() {
  const writes: string[] = [];
  const query = (sql: string) => {
    if (/^\s*(DELETE|INSERT|UPDATE)/i.test(sql)) writes.push(sql);
    if (/table_constraints/.test(sql))
      return Promise.resolve([
        { dependent_table: 'selection_criterion_condition_questions' },
      ]);
    if (/to_regclass\('public\.selection/.test(sql))
      return Promise.resolve([{ t: 'x' }]);
    if (/FROM selection_criterion_condition_questions l/.test(sql))
      return Promise.resolve([link]);
    return Promise.resolve([]);
  };
  const ds = {
    query,
    transaction: (fn: (m: unknown) => Promise<unknown>) => fn({ query }),
  } as unknown as DataSource;
  return { ds, writes };
}

describe('snapshot() y los criterios de selección (spec 113)', () => {
  it.each([
    ['pregunta', manifest('otra', 'o1')],
    ['opción', manifest('q1', 'otra')],
  ])(
    'aborta sin escribir si al manifiesto le falta una %s que usa un criterio',
    async (_, desired) => {
      const { ds, writes } = fakeDs();
      await expect(
        snapshot(ds, desired, { isProduction: false }),
      ).rejects.toThrow(/Energía eléctrica/);
      expect(writes).toEqual([]);
    },
  );

  it('quita los vínculos antes que las preguntas', async () => {
    const { ds, writes } = fakeDs();
    // El destino falso no simula la inserción del manifiesto: solo importa el
    // orden del borrado.
    await snapshot(ds, manifest('q1', 'o1'), { isProduction: false }).catch(
      () => undefined,
    );
    const at = (re: RegExp) => writes.findIndex((w) => re.test(w));
    const links = at(/DELETE FROM selection_criterion_condition_questions/);
    expect(links).toBeGreaterThanOrEqual(0);
    expect(links).toBeLessThan(at(/^DELETE FROM questions$/));
    expect(at(/DELETE FROM selection_criteria\b/)).toBe(-1);
  });
});
