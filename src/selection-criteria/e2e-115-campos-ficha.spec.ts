/**
 * Spec 115 — criterios sobre campos de la ficha: funciones puras y Excel.
 * `spec/115_criterios_campos_ficha.md`. NACEN EN ROJO (test-first); `require`
 * dinámico para que el archivo compile y cada caso falle en runtime.
 *
 * Criterios cubiertos: C05–C08 y C14.
 */

interface Answer {
  optionIds?: string[];
  numericValue?: number | null;
}
interface RecordData {
  departmentId: string | null;
  townId: string | null;
  cropIds: string[];
  area: number | null;
  altitude: number | null;
  age: number | null;
}
interface FieldDef {
  field: string;
  level: 'farm' | 'farmer';
  type: string;
  isSensitive: boolean;
}
interface Fields {
  RECORD_FIELDS: FieldDef[];
  operatorsForField(field: string): string[];
  fieldAnswer(this: void, field: string, record: RecordData): Answer | null;
}
interface Evaluator {
  evaluateCondition(
    c: Record<string, unknown>,
    units: (Answer | null)[],
  ): { result: string };
}

function load<T>(path: string): T {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(path) as T;
}
const fields = () => load<Fields>('./record-fields');

const EMPTY: RecordData = {
  departmentId: null,
  townId: null,
  cropIds: [],
  area: null,
  altitude: null,
  age: null,
};

/** Evalúa un campo con el evaluador del 113, una unidad por ficha. */
function run(
  field: string,
  operator: string,
  operands: { ids?: string[]; value?: number; valueTo?: number },
  records: Partial<RecordData>[],
  quantifier: 'any' | 'all' = 'any',
): string {
  const { RECORD_FIELDS, fieldAnswer } = fields();
  return load<Evaluator>('./criteria-evaluator').evaluateCondition(
    {
      conditionId: 'c',
      questionType: RECORD_FIELDS.find((f) => f.field === field)?.type,
      operator,
      optionIds: operands.ids ?? [],
      value: operands.value ?? null,
      valueTo: operands.valueTo ?? null,
      quantifier,
    },
    records.map((r) => fieldAnswer(field, { ...EMPTY, ...r })),
  ).result;
}

describe('Spec 115 — catálogo de campos', () => {
  it('es la lista cerrada de seis campos', () => {
    expect(fields().RECORD_FIELDS.map((f) => [f.field, f.level])).toEqual([
      ['farm.department', 'farm'],
      ['farm.town', 'farm'],
      ['farm.crops', 'farm'],
      ['farm.area', 'farm'],
      ['farm.altitude', 'farm'],
      ['farmer.age', 'farmer'],
    ]);
  });

  it('solo la edad es sensible (D115-6)', () => {
    const sensitive = fields().RECORD_FIELDS.filter((f) => f.isSensitive);
    expect(sensitive.map((f) => f.field)).toEqual(['farmer.age']);
  });

  const numeric = ['gt', 'gte', 'lt', 'lte', 'eq', 'between'];
  it.each([
    ['farm.department', ['in', 'not_in']],
    ['farm.town', ['in', 'not_in']],
    ['farm.crops', ['includes_any', 'includes_all', 'excludes_all']],
    ['farm.area', numeric],
    ['farm.altitude', numeric],
    ['farmer.age', numeric],
    ['farm.vereda', []],
  ])('operadores de %s', (field, expected) => {
    expect(fields().operatorsForField(field)).toEqual(expected);
  });
});

describe('Spec 115 — evaluación', () => {
  it.each([
    ['farm.department', 'departmentId'],
    ['farm.town', 'townId'],
  ])('C05: %s', (field, key) => {
    const ids = ['a', 'b'];
    expect(run(field, 'in', { ids }, [{ [key]: 'a' }])).toBe('cumple');
    expect(run(field, 'in', { ids }, [{ [key]: 'z' }])).toBe('no_cumple');
    expect(run(field, 'not_in', { ids }, [{ [key]: 'a' }])).toBe('no_cumple');
    expect(run(field, 'not_in', { ids }, [{ [key]: 'z' }])).toBe('cumple');
    expect(run(field, 'in', { ids }, [{}])).toBe('sin_informacion');
    expect(run(field, 'not_in', { ids }, [{}])).toBe('sin_informacion');
  });

  const crops: [string, string[], string[], string][] = [
    ['includes_any', ['cafe', 'cacao'], ['cafe'], 'cumple'],
    ['includes_any', ['cacao'], ['cafe'], 'no_cumple'],
    ['includes_all', ['cafe', 'cacao'], ['cafe'], 'no_cumple'],
    ['includes_all', ['cafe', 'cacao'], ['cacao', 'cafe'], 'cumple'],
    ['excludes_all', ['cacao'], ['cafe'], 'cumple'],
    ['excludes_all', ['cacao'], ['cafe', 'cacao'], 'no_cumple'],
    ['includes_any', ['cafe'], [], 'sin_informacion'],
    ['excludes_all', ['cafe'], [], 'sin_informacion'],
  ];
  it.each(crops)('C06: %s %j sobre %j → %s', (op, ids, cropIds, expected) => {
    expect(run('farm.crops', op, { ids }, [{ cropIds }])).toBe(expected);
  });

  const numbers: [string, number, number | undefined, number, string][] = [
    ['gt', 1, undefined, 1, 'no_cumple'],
    ['gte', 1, undefined, 1, 'cumple'],
    ['lt', 1, undefined, 0, 'cumple'],
    ['lte', 1, undefined, 2, 'no_cumple'],
    ['eq', 0, undefined, 0, 'cumple'],
    ['between', 1, 3, 3, 'cumple'],
    ['between', 1, 3, 3.1, 'no_cumple'],
  ];
  it.each(numbers)(
    'C07: %s %d (%s) sobre %d → %s',
    (op, value, valueTo, n, expected) => {
      expect(run('farm.area', op, { value, valueTo }, [{ area: n }])).toBe(
        expected,
      );
      expect(
        run('farm.altitude', op, { value, valueTo }, [{ altitude: n }]),
      ).toBe(expected);
    },
  );

  it.each(['farm.area', 'farm.altitude', 'farmer.age'])(
    'C07: %s vacío → sin información',
    (field) => {
      expect(run(field, 'gte', { value: 1 }, [{}])).toBe('sin_informacion');
    },
  );

  it('C08: edad con varios productores', () => {
    const people = [{ age: 30 }, { age: 70 }];
    const op = { value: 60 };
    expect(run('farmer.age', 'lte', op, people, 'any')).toBe('cumple');
    expect(run('farmer.age', 'lte', op, people, 'all')).toBe('no_cumple');
    expect(run('farmer.age', 'lte', op, [{ age: 30 }, {}], 'all')).toBe(
      'sin_informacion',
    );
    expect(run('farmer.age', 'lte', op, [], 'any')).toBe('no_aplica');
  });
});

describe('Spec 115 — C14: Excel', () => {
  interface Workbook {
    getWorksheet(
      name: string,
    ): { eachRow(cb: (row: { values: unknown }) => void): void } | undefined;
  }
  it('Metadatos explica que un dato vacío de la ficha es Sin información', () => {
    const { buildCriteriaWorkbook } = load<{
      buildCriteriaWorkbook(this: void, input: unknown): Workbook;
    }>('./criteria-workbook');
    const wb = buildCriteriaWorkbook({
      criteria: [],
      rows: [],
      adjustments: [],
      meta: { user: 'e2e', filters: {} },
    });
    const lines: string[] = [];
    wb.getWorksheet('Metadatos')?.eachRow((r) =>
      lines.push(JSON.stringify(r.values)),
    );
    expect(lines.join('\n')).toMatch(/ficha.*Sin información/i);
  });
});
