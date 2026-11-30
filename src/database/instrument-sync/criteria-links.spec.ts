import { DataSource } from 'typeorm';
import { applyPlan } from './apply';
import { SavedCriterionLink } from './criteria-links';
import { snapshot } from './snapshot';
import { InstrumentManifest } from './types';

jest.mock('./apply');
jest.mock('./plan', () => ({
  buildPlan: () => ({ operations: [], conflicts: [] }),
}));
jest.mock('./export', () => ({ exportManifest: () => Promise.resolve({}) }));

const applied = jest.mocked(applyPlan);

const initial: SavedCriterionLink[] = [2, 5].map((sort_order, i) => ({
  condition_id: 'k1',
  question_id: `q${i + 1}`,
  sort_order,
  criterion_name: 'Energía eléctrica',
  option_ids: ['o1'],
}));

const manifest = (questions: Record<string, string[]>) =>
  ({
    instruments: [
      {
        instrumentId: 'i1',
        sections: [
          {
            questions: Object.entries(questions).map(([questionId, ids]) => ({
              questionId,
              options: ids.map((optionId) => ({ optionId })),
            })),
          },
        ],
      },
    ],
  }) as unknown as InstrumentManifest;

const complete = manifest({ q1: ['o1'], q2: [] });

/**
 * Destino en memoria: guarda los vínculos, revierte por transacción, impide
 * borrar `questions` con vínculos (RESTRICT) y registra las escrituras.
 */
function fakeDs() {
  const state = { links: [...initial], writes: [] as string[] };
  // eslint-disable-next-line @typescript-eslint/require-await
  const query = async (sql: string, params: unknown[] = []) => {
    if (/^\s*(DELETE|INSERT|UPDATE)/i.test(sql)) state.writes.push(sql);
    if (/table_constraints/.test(sql))
      return [{ dependent_table: 'selection_criterion_condition_questions' }];
    if (/to_regclass\('public\.selection/.test(sql)) return [{ t: 'x' }];
    if (/DELETE FROM selection_criterion_condition_questions/.test(sql)) {
      state.links = state.links.filter(
        (l) => !(l.condition_id === params[0] && l.question_id === params[1]),
      );
    } else if (/INSERT INTO selection_criterion_condition_q/.test(sql)) {
      state.links.push({
        ...initial[0],
        condition_id: params[0] as string,
        question_id: params[1] as string,
        sort_order: params[2] as number,
      });
    } else if (/FROM selection_criterion_condition_questions l/.test(sql)) {
      return [...state.links];
    } else if (/^DELETE FROM questions$/.test(sql) && state.links.length) {
      throw new Error('RESTRICT');
    }
    return [];
  };
  const manager = { query };
  const ds = {
    query,
    transaction: async (fn: (m: unknown) => Promise<unknown>) => {
      const before = [...state.links];
      try {
        return await fn(manager);
      } catch (e) {
        state.links = before;
        throw e;
      }
    },
  } as unknown as DataSource;
  return { ds, manager, state };
}

const run = (ds: DataSource, m: InstrumentManifest) =>
  snapshot(ds, m, { isProduction: false });

describe('snapshot() y los criterios de selección (spec 113)', () => {
  beforeEach(() => {
    applied.mockReset();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('deja los vínculos idénticos, orden incluido, y no borra criterios', async () => {
    const { ds, manager, state } = fakeDs();
    await run(ds, complete);
    expect(state.links).toEqual(initial);
    // Aplica sobre la transacción de snapshot(), no por una conexión aparte.
    expect(applied.mock.calls[0][0]).toBe(manager);
    expect(
      state.writes.filter((w) =>
        /selection_criteri(a|on_conditions)\b/.test(w),
      ),
    ).toEqual([]);
  });

  it('si falla la aplicación, no se pierde ningún vínculo', async () => {
    const { ds, state } = fakeDs();
    applied.mockRejectedValue(new Error('tipo de actor desconocido'));
    await expect(run(ds, complete)).rejects.toThrow('tipo de actor');
    expect(state.links).toEqual(initial);
  });

  it.each([
    ['falta una pregunta', manifest({ q1: ['o1'] })],
    ['falta una opción', manifest({ q1: [], q2: [] })],
    [
      'una opción pasó a otra pregunta',
      manifest({ q1: [], q2: [], q3: ['o1'] }),
    ],
  ])('aborta sin escribir si %s de un criterio', async (_, desired) => {
    const { ds, state } = fakeDs();
    await expect(run(ds, desired)).rejects.toThrow(/Energía eléctrica/);
    expect(state.writes).toEqual([]);
  });
});
