/**
 * Spec 114 — evaluación fiel a las respuestas: funciones puras y Excel.
 * `spec/114_evaluacion_fiel_criterios.md`.
 *
 * NACEN EN ROJO (test-first), salvo los casos que protegen el comportamiento
 * del 113. `require` dinámico: los módulos nuevos aún no existen y cada caso
 * debe fallar en runtime, no al compilar.
 *
 * Criterios cubiertos: C01–C05, C07–C12 y C16.
 */

type Tri = 'cumple' | 'no_cumple' | 'sin_informacion' | 'no_aplica';
type Mode = 'all' | 'any' | 'any_known' | 'fallback';

interface Answer {
  booleanValue?: boolean | null;
  numericValue?: number | null;
  optionIds?: string[];
  textValue?: string | null;
  unitOptionId?: string | null;
  unitText?: string | null;
  attachmentCount?: number;
}

interface Condition {
  conditionId: string;
  questionType: string;
  operator: string;
  value?: number | null;
  valueTo?: number | null;
  unitOptionIds?: string[];
  unitTexts?: string[];
  quantifier: 'any' | 'all';
}

interface Evaluator {
  combineConditions(mode: Mode, results: Tri[]): string;
  evaluateCondition(
    c: Condition,
    units: (Answer | null)[],
  ): { result: Tri; warnings: string[] };
  evaluateCriterion(
    criterion: Record<string, unknown>,
    farm: { departmentId: string | null; cropIds: string[] },
    units: Record<string, (Answer | null)[]>,
  ): { status: string; incomplete: boolean };
  summarizePhase(results: { criterion: unknown; effective: string }[]): {
    verdict: string;
  };
}

interface Survey {
  surveyId: string;
  createdAt: string;
}

interface VisitModule {
  VISIT_WINDOW_MS: number;
  hasAnswer(c: Condition, a: Answer): boolean;
  pickVisitAnswer(
    surveys: Survey[],
    answerOf: (surveyId: string) => Answer | null,
  ): { survey: Survey; answer: Answer | null; sameVisit: boolean } | null;
}

interface UnitModule {
  unitFactor(text: string): { dimension: string; factor: number } | null;
  convertUnit(value: number, from: string, to: string): number | null;
}

function load<T>(path: string): T {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(path) as T;
}
const evaluator = () => load<Evaluator>('./criteria-evaluator');
const visit = () => load<VisitModule>('./visit-answer');
const units = () => load<UnitModule>('./unit-table');

const C: Tri = 'cumple';
const N: Tri = 'no_cumple';
const U: Tri = 'sin_informacion';
const X: Tri = 'no_aplica';

describe('Spec 114 — combinación', () => {
  const table: [Mode, Tri[], string][] = [
    // C01
    ['any_known', [C, N, U], 'cumple'],
    ['any_known', [N, U], 'no_cumple'],
    ['any_known', [U, N], 'no_cumple'],
    ['any_known', [X, N], 'no_cumple'],
    ['any_known', [U, U], 'sin_informacion'],
    ['any_known', [X, U], 'sin_informacion'],
    ['any_known', [X, X], 'no_aplica'],
    // C02
    ['fallback', [N, C], 'no_cumple'],
    ['fallback', [C, N], 'cumple'],
    ['fallback', [U, N, C], 'no_cumple'],
    ['fallback', [X, U, C], 'cumple'],
    ['fallback', [U, X], 'sin_informacion'],
    ['fallback', [X, X], 'no_aplica'],
    // C03 — sin cambios frente al 113
    ['any', [N, U], 'sin_informacion'],
    ['any', [N, C], 'cumple'],
    ['any', [N, N], 'no_cumple'],
    ['all', [C, U], 'parcial'],
    ['all', [N, U], 'no_cumple'],
    ['all', [U, U], 'sin_informacion'],
  ];
  it.each(table)('%s %j → %s', (mode, results, expected) => {
    expect(evaluator().combineConditions(mode, results)).toBe(expected);
  });

  const yes: Answer = { booleanValue: true };
  const no: Answer = { booleanValue: false };
  const run = (combination: Mode, a: Answer | null, b: Answer | null) =>
    evaluator().evaluateCriterion(
      {
        criterionId: 'k',
        phase: 'preselection',
        kind: 'inclusion',
        weight: 'mandatory',
        combination,
        departmentIds: [],
        cropIds: [],
        conditions: ['a', 'b'].map((conditionId) => ({
          conditionId,
          questionType: 'yes_no',
          operator: 'is_true',
          quantifier: 'any',
        })),
      },
      { departmentId: null, cropIds: [] },
      { a: [a], b: [b] },
    );

  it('C04: fallback resuelto no queda incompleto', () => {
    expect(run('fallback', yes, null)).toMatchObject({
      status: 'cumple',
      incomplete: false,
    });
    expect(run('fallback', null, no)).toMatchObject({
      status: 'no_cumple',
      incomplete: false,
    });
  });

  it('C04: fallback sin ningún dato queda incompleto', () => {
    expect(run('fallback', null, null)).toMatchObject({
      status: 'sin_informacion',
      incomplete: true,
    });
  });

  it('C04: any_known conserva la marca si falta un dato', () => {
    expect(run('any_known', no, null)).toMatchObject({
      status: 'no_cumple',
      incomplete: true,
    });
  });

  it('C05: un No con otra condición sin dato da «No cumple obligatorios»', () => {
    const { status } = run('any_known', no, null);
    const summary = evaluator().summarizePhase([
      {
        criterion: { criterionId: 'k', kind: 'inclusion', weight: 'mandatory' },
        effective: status,
      },
    ]);
    expect(summary.verdict).toBe('no_cumple_obligatorios');
  });
});

describe('Spec 114 — misma visita', () => {
  const T0 = Date.parse('2026-11-30T15:00:00.000Z');
  const at = (surveyId: string, minutesBefore: number): Survey => ({
    surveyId,
    createdAt: new Date(T0 - minutesBefore * 60_000).toISOString(),
  });
  const pick = (surveys: Survey[], answers: Record<string, Answer | null>) =>
    visit().pickVisitAnswer(surveys, (id) => answers[id] ?? null);
  const yes: Answer = { booleanValue: true };

  it('D114-5: la ventana es de 2 horas', () => {
    expect(visit().VISIT_WINDOW_MS).toBe(2 * 60 * 60 * 1000);
  });

  it('sin encuestas devuelve null', () => {
    expect(pick([], {})).toBeNull();
  });

  it('C07: usa la otra encuesta de la visita si la más reciente no respondió', () => {
    const r = pick([at('b', 0), at('a', 1)], { a: yes });
    expect(r).toMatchObject({ survey: { surveyId: 'a' }, sameVisit: true });
    expect(r?.answer).toEqual(yes);
  });

  it('C07: si respondió la más reciente, no hay recurso', () => {
    expect(pick([at('b', 0), at('a', 1)], { a: yes, b: yes })).toMatchObject({
      survey: { surveyId: 'b' },
      sameVisit: false,
    });
  });

  it('C09: un No en la más reciente no cede ante un Sí anterior', () => {
    const no: Answer = { booleanValue: false };
    expect(pick([at('b', 0), at('a', 1)], { a: yes, b: no })?.answer).toEqual(
      no,
    );
  });

  it('C09: un cero también es respuesta', () => {
    const zero: Answer = { numericValue: 0 };
    expect(
      pick([at('b', 0), at('a', 1)], { a: { numericValue: 5 }, b: zero })
        ?.answer,
    ).toEqual(zero);
  });

  const answered: [string, string, Answer, boolean][] = [
    ['yes_no', 'is_true', { booleanValue: false }, true],
    ['yes_no', 'is_true', { attachmentCount: 1 }, false],
    ['yes_no', 'is_true', {}, false],
    ['single_choice', 'in', { optionIds: ['a'] }, true],
    ['single_choice', 'in', { optionIds: [], textValue: 'x' }, false],
    ['numeric', 'gte', { numericValue: 0 }, true],
    ['numeric_with_unit', 'gte', { numericValue: 1 }, true],
    ['numeric_with_unit', 'gte', { unitOptionId: 'ha' }, false],
    ['open_text', 'answered', { textValue: '  ' }, false],
    ['open_text', 'answered', { textValue: 'x' }, true],
    ['image', 'answered', { attachmentCount: 1 }, true],
  ];
  it.each(answered)(
    'D114-6: %s con %s y %j → respondió = %s',
    (questionType, operator, answer, expected) => {
      const c: Condition = {
        conditionId: 'c',
        questionType,
        operator,
        quantifier: 'any',
      };
      expect(visit().hasAnswer(c, answer)).toBe(expected);
    },
  );

  it('ordena por su cuenta y desempata por surveyId', () => {
    expect(pick([at('a', 1), at('b', 0)], { a: yes, b: yes })).toMatchObject({
      survey: { surveyId: 'b' },
    });
    for (const list of [
      [at('a', 0), at('b', 0)],
      [at('b', 0), at('a', 0)],
    ]) {
      expect(pick(list, { a: yes, b: yes })).toMatchObject({
        survey: { surveyId: 'b' },
      });
    }
  });

  it('límite conocido: con varias unidades el cuantificador no cambia', () => {
    const c: Condition = {
      conditionId: 'c',
      questionType: 'yes_no',
      operator: 'is_true',
      quantifier: 'any',
    };
    expect(
      evaluator().evaluateCondition(c, [{ booleanValue: false }, null]).result,
    ).toBe('sin_informacion');
  });

  it('C08: el límite de 2 h es inclusive y después no se recurre', () => {
    expect(pick([at('b', 0), at('a', 120)], { a: yes })).toMatchObject({
      survey: { surveyId: 'a' },
    });
    expect(pick([at('b', 0), at('a', 121)], { a: yes })).toMatchObject({
      survey: { surveyId: 'b' },
      answer: null,
      sameVisit: false,
    });
  });

  it('C08: la ventana se ancla en la más reciente, sin encadenar', () => {
    const r = pick([at('c', 0), at('b', 90), at('a', 150)], { a: yes });
    expect(r).toMatchObject({ survey: { surveyId: 'c' }, answer: null });
  });

  it('entre varias de la visita gana la más reciente que respondió', () => {
    const r = pick([at('c', 0), at('b', 10), at('a', 20)], { a: yes, b: yes });
    expect(r).toMatchObject({ survey: { surveyId: 'b' } });
  });
});

describe('Spec 114 — unidades', () => {
  const conversions: [number, string, string, number][] = [
    [10_000, 'Metros cuadrados', 'Hectáreas', 1],
    [10_000, 'metro cuadrado (m²)', 'hectárea (ha)', 1],
    [1, 'Kilómetros cuadrados', 'Hectáreas', 100],
    [1, 'cuadra', 'hectárea (ha)', 0.64],
    [1, 'fanegada', 'hectárea (ha)', 0.64],
    [1, 'plaza', 'hectárea (ha)', 0.64],
    [0.64, 'hectárea (ha)', 'cuadra', 1],
    [2, 'horas', 'minutos', 120],
    [90, 'minutos', 'horas', 1.5],
    [1, 'días', 'horas', 24],
    [1, 'dias', 'horas', 24],
    [2, 't', 'kg', 2000],
    [1, 'm³', 'L', 1000],
    [1, 'hora', 'minutos', 60],
    [1, 'tonelada', 'kilogramos', 1000],
    [1, 'día', 'horas', 24],
    [1, 'litro', 'L', 1],
  ];
  it.each(conversions)('C10: %d %s → %s = %d', (value, from, to, expected) => {
    expect(units().convertUnit(value, from, to)).toBeCloseTo(expected, 9);
  });

  it.each([
    'arrobas por hectárea al año',
    '@ (arrobas)/ha/año',
    'cargas',
    'kg/ha/año',
    'kg/hora',
    'plantas por cuadra',
    'L/m²',
    'COP',
    'meses',
    'años',
    'CC',
    'kg (por hectárea)',
    'días (jornales)',
  ])('C11: «%s» está fuera de la tabla', (text) => {
    expect(units().unitFactor(text)).toBeNull();
  });

  it('C11: no convierte entre dimensiones', () => {
    expect(units().convertUnit(1, 'horas', 'hectárea (ha)')).toBeNull();
  });

  const area = (over: Partial<Condition> = {}): Condition => ({
    conditionId: 'c',
    questionType: 'numeric_with_unit',
    operator: 'gte',
    value: 1,
    unitOptionIds: ['ha'],
    unitTexts: ['hectárea (ha)'],
    quantifier: 'any',
    ...over,
  });
  const ans = (
    numericValue: number,
    unitOptionId: string | null,
    unitText: string | null,
  ): Answer => ({ numericValue, unitOptionId, unitText });
  const run = (c: Condition, a: Answer) =>
    evaluator().evaluateCondition(c, [a]);

  it('C10: 10 000 m² cumplen «≥ 1 ha», con aviso', () => {
    const r = run(area(), ans(10_000, 'm2', 'metro cuadrado (m²)'));
    expect(r.result).toBe('cumple');
    expect(r.warnings).toContain('unidad_convertida');
  });

  it('C10: 9 999 m² no cumplen «≥ 1 ha»', () => {
    const r = run(area(), ans(9_999, 'm2', 'metro cuadrado (m²)'));
    expect(r.result).toBe('no_cumple');
  });

  it.each([
    ['eq', 0.64, null],
    ['gte', 0.64, null],
    ['lte', 0.64, null],
    ['between', 0.1, 0.64],
  ])('C10: 6 400 m² en el borde de 0,64 ha con %s', (operator, value, to) => {
    const c = area({
      operator: operator,
      value: value,
      valueTo: to,
    });
    expect(run(c, ans(6_400, 'm2', 'metro cuadrado (m²)')).result).toBe(
      'cumple',
    );
  });

  it.each(['gt', 'lt'])('C10: en el borde, %s no cumple', (operator) => {
    const c = area({ operator, value: 0.64 });
    expect(run(c, ans(6_400, 'm2', 'metro cuadrado (m²)')).result).toBe(
      'no_cumple',
    );
  });

  it('C11: unidad fuera de la tabla → sin información', () => {
    const r = run(area(), ans(50, 'x', 'plantas por cuadra'));
    expect(r.result).toBe('sin_informacion');
    expect(r.warnings).toContain('unidad_distinta');
    expect(r.warnings).not.toContain('unidad_convertida');
  });

  it('C12: aceptadas equivalentes («hectárea (ha)» y «Hectáreas») convierten', () => {
    const c = area({
      unitOptionIds: ['ha', 'ha2'],
      unitTexts: ['hectárea (ha)', 'Hectáreas'],
    });
    expect(run(c, ans(20_000, 'm2', 'Metros cuadrados')).result).toBe('cumple');
  });

  it('C12: aceptadas que no equivalen no convierten (unidad_ambigua)', () => {
    const c = area({
      unitOptionIds: ['ha', 'cuadra'],
      unitTexts: ['hectárea (ha)', 'cuadra'],
    });
    const r = run(c, ans(20_000, 'm2', 'metro cuadrado (m²)'));
    expect(r.result).toBe('sin_informacion');
    expect(r.warnings).toContain('unidad_ambigua');
  });

  it('C12: una respuesta en unidad aceptada se compara sin convertir', () => {
    const c = area({
      unitOptionIds: ['ha', 'cuadra'],
      unitTexts: ['hectárea (ha)', 'cuadra'],
    });
    const r = run(c, ans(1, 'cuadra', 'cuadra'));
    expect(r.result).toBe('cumple');
    expect(r.warnings).not.toContain('unidad_convertida');
  });

  const mixed: [string, string[], string, string][] = [
    [
      'aceptada fuera de la tabla',
      ['hectárea (ha)', 'cargas'],
      'plaza',
      'unidad_ambigua',
    ],
    ['aceptadas de dos dimensiones', ['kg', 'L'], 't', 'unidad_ambigua'],
    ['ninguna aceptada en la tabla', ['cargas'], 'kg', 'unidad_distinta'],
    [
      'respuesta fuera, aceptadas distintas',
      ['hectárea (ha)', 'cuadra'],
      'cargas',
      'unidad_distinta',
    ],
    ['otra dimensión', ['hectárea (ha)'], 'horas', 'unidad_distinta'],
    ['ninguna aceptada existe', [], 'hectárea (ha)', 'unidad_distinta'],
  ];
  it.each(mixed)('precedencia: %s', (_name, texts, from, warning) => {
    const c = area({ unitOptionIds: texts, unitTexts: texts });
    const r = run(c, ans(50, 'otro', from));
    expect(r.result).toBe('sin_informacion');
    expect(r.warnings).toEqual([warning]);
  });

  it('precedencia: misma unidad con otro id compara sin aviso', () => {
    const r = run(area(), ans(1, 'otro', 'Hectáreas'));
    expect(r).toEqual({ result: 'cumple', warnings: [] });
  });

  it('con umbral 0 la comparación es exacta', () => {
    const c = area({ operator: 'gt', value: 0 });
    expect(run(c, ans(0.001, 'm2', 'metro cuadrado (m²)')).result).toBe(
      'cumple',
    );
  });

  it('sin unidad sigue en sin información con sin_unidad', () => {
    const r = run(area(), ans(5, null, null));
    expect(r.result).toBe('sin_informacion');
    expect(r.warnings).toContain('sin_unidad');
  });
});

describe('Spec 114 — C16: Excel', () => {
  interface Sheet {
    eachRow(cb: (row: { values: unknown }) => void): void;
  }
  interface WorkbookModule {
    buildCriteriaWorkbook(input: unknown): {
      getWorksheet(name: string): Sheet | undefined;
    };
  }
  const text = (name: string): string => {
    const wb = load<WorkbookModule>(
      './criteria-workbook',
    ).buildCriteriaWorkbook({
      criteria: (['any_known', 'fallback'] as const).map((combination) => ({
        criterionId: combination,
        name: `K ${combination}`,
        phase: 'preselection',
        kind: 'inclusion',
        weight: 'mandatory',
        combination,
        archived: false,
        isSensitive: false,
        conditions: [],
      })),
      rows: [],
      adjustments: [],
      meta: { user: 'e2e', filters: {} },
    });
    const lines: string[] = [];
    wb.getWorksheet(name)?.eachRow((r) => lines.push(JSON.stringify(r.values)));
    return lines.join('\n');
  };

  it('la hoja Criterios rotula los dos modos', () => {
    const t = text('Criterios');
    expect(t).toContain('Alguna, ignorando las sin información');
    expect(t).toContain('Primera con información');
  });

  it('Metadatos describe los modos, la visita y la conversión', () => {
    const t = text('Metadatos');
    expect(t).toMatch(/ignorando las sin información/i);
    expect(t).toMatch(/primera con información/i);
    expect(t).toMatch(/2 horas/);
    expect(t).toMatch(/unidad.*se convierte/i);
    expect(t).not.toContain(
      'Si no respondió la pregunta, queda Sin información',
    );
    expect(t).not.toContain('Lo desconocido nunca se convierte'); // falso con any_known
  });
});
