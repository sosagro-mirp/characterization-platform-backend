/**
 * Spec 113 — evaluador de criterios de selección: funciones puras.
 * `spec/113_criterios_seleccion_unidades_productivas.md`, "Reglas de negocio".
 *
 * ESTAS PRUEBAS NACEN EN ROJO (enfoque test-first): `criteria-evaluator` no
 * existe. Se carga con `require` dinámico para que el archivo compile y cada
 * caso falle en runtime nombrando el módulo esperado.
 *
 * Contrato propuesto (la implementación lo respeta o ajusta este archivo con
 * aprobación). El evaluador NO resuelve qué encuesta ni qué unidad corresponde:
 * recibe, por condición, la respuesta ya resuelta de cada unidad (productor o
 * cultivo de la finca), o `null` si la unidad no tiene respuesta. Esa
 * resolución (atribución e inferencias del 98, encuesta contable más reciente)
 * es del cargador y la cubre `test/e2e-113-criterios-seleccion.e2e-spec.ts`.
 *
 * Criterios cubiertos: C05, C08–C11 y C13.
 */

type Tri = 'cumple' | 'no_cumple' | 'sin_informacion' | 'no_aplica';
type CriterionStatus = Tri | 'parcial';

interface Answer {
  optionIds?: string[];
  numericValue?: number | null;
  unitOptionId?: string | null;
  booleanValue?: boolean | null;
  textValue?: string | null;
  attachmentCount?: number;
}

interface Condition {
  conditionId: string;
  questionType: string;
  operator: string;
  optionIds?: string[];
  unitOptionIds?: string[];
  value?: number | null;
  valueTo?: number | null;
  quantifier: 'any' | 'all';
}

interface ConditionResult {
  result: Tri;
  warnings: string[];
}

interface Criterion {
  criterionId: string;
  phase: 'preselection' | 'selection';
  kind: 'inclusion' | 'exclusion';
  weight: 'mandatory' | 'desirable';
  combination: 'all' | 'any';
  departmentIds: string[];
  cropIds: string[];
  conditions: Condition[];
}

interface FarmScope {
  departmentId: string | null;
  cropIds: string[];
}

interface CriterionResult {
  status: CriterionStatus;
  incomplete: boolean;
  conditions: (ConditionResult & { conditionId: string })[];
}

interface PhaseSummary {
  verdict:
    | 'excluida'
    | 'no_cumple_obligatorios'
    | 'incompleta'
    | 'cumple_obligatorios'
    | 'sin_criterios';
  mandatoryMet: number;
  mandatoryTotal: number;
  desirableScore: number;
  desirableMax: number;
}

interface EvaluatorModule {
  /** `units` = una respuesta por unidad evaluada; `[]` = sin unidades aplicables. */
  evaluateCondition(
    condition: Condition,
    units: (Answer | null)[],
  ): ConditionResult;
  combineConditions(
    combination: 'all' | 'any',
    results: Tri[],
  ): CriterionStatus;
  evaluateCriterion(
    criterion: Criterion,
    farm: FarmScope,
    unitsByCondition: Record<string, (Answer | null)[]>,
  ): CriterionResult;
  summarizePhase(
    results: { criterion: Criterion; effective: CriterionStatus }[],
  ): PhaseSummary;
  isOverrideStale(
    override: {
      autoStatusAtOverride: CriterionStatus;
      criterionVersion: number;
    },
    current: { autoStatus: CriterionStatus; criterionVersion: number },
  ): boolean;
}

function evaluator(): EvaluatorModule {
  const modulePath = './criteria-evaluator';
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(modulePath) as EvaluatorModule;
}

const cond = (over: Partial<Condition>): Condition => ({
  conditionId: 'c1',
  questionType: 'yes_no',
  operator: 'is_true',
  quantifier: 'any',
  ...over,
});

const one = (condition: Condition, answer: Answer | null): Tri =>
  evaluator().evaluateCondition(condition, [answer]).result;

describe('Spec 113 — C05: operadores por tipo de pregunta', () => {
  describe('opción única', () => {
    const c = cond({
      questionType: 'single_choice',
      operator: 'in',
      optionIds: ['o1', 'o2'],
    });
    it('in', () => {
      expect(one(c, { optionIds: ['o2'] })).toBe('cumple');
      expect(one(c, { optionIds: ['o3'] })).toBe('no_cumple');
    });
    it('not_in', () => {
      expect(one({ ...c, operator: 'not_in' }, { optionIds: ['o3'] })).toBe(
        'cumple',
      );
      expect(one({ ...c, operator: 'not_in' }, { optionIds: ['o1'] })).toBe(
        'no_cumple',
      );
    });
  });

  describe('selección múltiple', () => {
    const base = cond({
      questionType: 'multiple_choice',
      optionIds: ['a', 'b'],
    });
    it('includes_any', () => {
      expect(
        one({ ...base, operator: 'includes_any' }, { optionIds: ['b', 'z'] }),
      ).toBe('cumple');
      expect(
        one({ ...base, operator: 'includes_any' }, { optionIds: ['z'] }),
      ).toBe('no_cumple');
    });
    it('includes_all', () => {
      expect(
        one(
          { ...base, operator: 'includes_all' },
          { optionIds: ['a', 'b', 'z'] },
        ),
      ).toBe('cumple');
      expect(
        one({ ...base, operator: 'includes_all' }, { optionIds: ['a'] }),
      ).toBe('no_cumple');
    });
    it('excludes_all', () => {
      expect(
        one({ ...base, operator: 'excludes_all' }, { optionIds: ['z'] }),
      ).toBe('cumple');
      expect(
        one({ ...base, operator: 'excludes_all' }, { optionIds: ['a'] }),
      ).toBe('no_cumple');
    });
    it('"Otros" cuenta como una opción más', () => {
      const otros = { ...base, operator: 'includes_any', optionIds: ['otros'] };
      expect(one(otros, { optionIds: ['otros'], textValue: 'Plátano' })).toBe(
        'cumple',
      );
    });
  });

  describe('numérico', () => {
    const n = (operator: string, value: number, valueTo?: number) =>
      cond({ questionType: 'numeric', operator, value, valueTo });
    it.each([
      ['gt', 2, undefined, 3, 'cumple'],
      ['gt', 3, undefined, 3, 'no_cumple'],
      ['gte', 3, undefined, 3, 'cumple'],
      ['lt', 3, undefined, 2, 'cumple'],
      ['lte', 3, undefined, 4, 'no_cumple'],
      ['eq', 3, undefined, 3, 'cumple'],
      ['between', 1, 3, 1, 'cumple'],
      ['between', 1, 3, 3, 'cumple'],
      ['between', 1, 3, 3.5, 'no_cumple'],
    ] as const)('%s %s..%s con %s → %s', (op, v, to, answer, expected) => {
      expect(one(n(op, v, to), { numericValue: answer })).toBe(expected);
    });
  });

  describe('número con unidad', () => {
    const c = cond({
      questionType: 'numeric_with_unit',
      operator: 'gte',
      value: 1,
      unitOptionIds: ['ha'],
    });
    it('misma unidad: compara el valor', () => {
      expect(one(c, { numericValue: 2, unitOptionId: 'ha' })).toBe('cumple');
      expect(one(c, { numericValue: 0.5, unitOptionId: 'ha' })).toBe(
        'no_cumple',
      );
    });
    it('otra unidad: sin información con aviso unidad_distinta', () => {
      const r = evaluator().evaluateCondition(c, [
        { numericValue: 20000, unitOptionId: 'm2' },
      ]);
      expect(r.result).toBe('sin_informacion');
      expect(r.warnings).toContain('unidad_distinta');
    });
  });

  it('sí/no', () => {
    expect(one(cond({ operator: 'is_true' }), { booleanValue: true })).toBe(
      'cumple',
    );
    expect(one(cond({ operator: 'is_false' }), { booleanValue: true })).toBe(
      'no_cumple',
    );
  });

  it('answered: texto no vacío o adjunto', () => {
    const t = cond({ questionType: 'open_text', operator: 'answered' });
    expect(one(t, { textValue: 'algo' })).toBe('cumple');
    expect(one(t, { textValue: '   ' })).toBe('no_cumple');
    const m = cond({ questionType: 'image', operator: 'answered' });
    expect(one(m, { attachmentCount: 1 })).toBe('cumple');
  });

  it('sin respuesta: sin información (no se convierte en no cumple)', () => {
    expect(one(cond({ operator: 'is_true' }), null)).toBe('sin_informacion');
  });
});

describe('Spec 113 — C08: cuantificador con lógica de tres valores', () => {
  const ev = (quantifier: 'any' | 'all', units: (Answer | null)[]) =>
    evaluator().evaluateCondition(cond({ quantifier }), units).result;
  const yes = { booleanValue: true };
  const no = { booleanValue: false };

  it('any: basta un cultivo que cumpla', () => {
    expect(ev('any', [yes, no])).toBe('cumple');
    expect(ev('any', [yes, null])).toBe('cumple');
  });
  it('any: ninguno cumple y alguno sin dato → sin información', () => {
    expect(ev('any', [no, null])).toBe('sin_informacion');
    expect(ev('any', [no, no])).toBe('no_cumple');
  });
  it('all: uno sin dato y otro que cumple → sin información', () => {
    expect(ev('all', [yes, null])).toBe('sin_informacion');
  });
  it('all: uno que no cumple basta para no cumplir', () => {
    expect(ev('all', [yes, no])).toBe('no_cumple');
    expect(ev('all', [no, null])).toBe('no_cumple');
    expect(ev('all', [yes, yes])).toBe('cumple');
  });
  it('sin unidades aplicables → no aplica', () => {
    expect(ev('any', [])).toBe('no_aplica');
  });
});

describe('Spec 113 — C09: combinación del criterio', () => {
  const all = (r: Tri[]) => evaluator().combineConditions('all', r);
  const any = (r: Tri[]) => evaluator().combineConditions('any', r);

  it('all', () => {
    expect(all(['cumple', 'cumple'])).toBe('cumple');
    expect(all(['cumple', 'no_cumple'])).toBe('parcial');
    expect(all(['cumple', 'sin_informacion'])).toBe('parcial');
    expect(all(['no_cumple', 'no_cumple'])).toBe('no_cumple');
    expect(all(['no_cumple', 'sin_informacion'])).toBe('no_cumple');
    expect(all(['sin_informacion', 'sin_informacion'])).toBe('sin_informacion');
  });
  it('las condiciones no aplicables no cuentan', () => {
    expect(all(['cumple', 'no_aplica'])).toBe('cumple');
    expect(all(['no_aplica', 'no_aplica'])).toBe('no_aplica');
    expect(all([])).toBe('no_aplica');
  });
  it('any', () => {
    expect(any(['no_cumple', 'cumple'])).toBe('cumple');
    expect(any(['no_cumple', 'sin_informacion'])).toBe('sin_informacion');
    expect(any(['no_cumple', 'no_cumple'])).toBe('no_cumple');
  });
});

describe('Spec 113 — C10: ámbito por departamento y cultivo', () => {
  const criterion = (over: Partial<Criterion> = {}): Criterion => ({
    criterionId: 'k1',
    phase: 'preselection',
    kind: 'inclusion',
    weight: 'mandatory',
    combination: 'all',
    departmentIds: [],
    cropIds: [],
    conditions: [cond({ conditionId: 'c1' })],
    ...over,
  });
  const units = { c1: [{ booleanValue: true }] };

  it('listas vacías = todos', () => {
    const r = evaluator().evaluateCriterion(
      criterion(),
      { departmentId: 'caq', cropIds: ['cacao'] },
      units,
    );
    expect(r.status).toBe('cumple');
  });
  it('fuera del departamento → no aplica', () => {
    const r = evaluator().evaluateCriterion(
      criterion({ departmentIds: ['ant'] }),
      { departmentId: 'caq', cropIds: ['cafe'] },
      units,
    );
    expect(r.status).toBe('no_aplica');
  });
  it('sin ninguno de los cultivos del criterio → no aplica', () => {
    const r = evaluator().evaluateCriterion(
      criterion({ cropIds: ['cafe'] }),
      { departmentId: 'ant', cropIds: ['cacao'] },
      units,
    );
    expect(r.status).toBe('no_aplica');
  });
  it('finca sin departamento con lista no vacía → no aplica', () => {
    const r = evaluator().evaluateCriterion(
      criterion({ departmentIds: ['ant'] }),
      { departmentId: null, cropIds: ['cafe'] },
      units,
    );
    expect(r.status).toBe('no_aplica');
  });
  it('incomplete cuando alguna condición queda sin información', () => {
    const r = evaluator().evaluateCriterion(
      criterion({
        conditions: [cond({ conditionId: 'c1' }), cond({ conditionId: 'c2' })],
      }),
      { departmentId: 'ant', cropIds: ['cafe'] },
      { c1: [{ booleanValue: true }], c2: [null] },
    );
    expect(r.status).toBe('parcial');
    expect(r.incomplete).toBe(true);
    expect(r.conditions.map((c) => c.conditionId)).toEqual(['c1', 'c2']);
  });
});

describe('Spec 113 — C11: resumen por fase', () => {
  const k = (
    id: string,
    kind: Criterion['kind'],
    weight: Criterion['weight'],
  ): Criterion => ({
    criterionId: id,
    phase: 'preselection',
    kind,
    weight,
    combination: 'all',
    departmentIds: [],
    cropIds: [],
    conditions: [],
  });
  const sum = (items: [Criterion, CriterionStatus][]) =>
    evaluator().summarizePhase(
      items.map(([criterion, effective]) => ({ criterion, effective })),
    );

  const OBL = k('o', 'inclusion', 'mandatory');
  const OBL2 = k('o2', 'inclusion', 'mandatory');
  const EXC = k('x', 'exclusion', 'mandatory');
  const DES = k('d', 'inclusion', 'desirable');
  const DES2 = k('d2', 'inclusion', 'desirable');

  it('excluida gana aunque cumpla los obligatorios', () => {
    expect(
      sum([
        [OBL, 'cumple'],
        [EXC, 'cumple'],
      ]).verdict,
    ).toBe('excluida');
  });
  it('no cumple obligatorios gana sobre incompleta', () => {
    expect(
      sum([
        [OBL, 'no_cumple'],
        [OBL2, 'sin_informacion'],
      ]).verdict,
    ).toBe('no_cumple_obligatorios');
  });
  it('incompleta: obligatorio parcial o exclusión sin información', () => {
    expect(sum([[OBL, 'parcial']]).verdict).toBe('incompleta');
    expect(
      sum([
        [OBL, 'cumple'],
        [EXC, 'sin_informacion'],
      ]).verdict,
    ).toBe('incompleta');
  });
  it('cumple obligatorios: cumple o no aplica, y exclusión no cumplida', () => {
    const s = sum([
      [OBL, 'cumple'],
      [OBL2, 'no_aplica'],
      [EXC, 'no_cumple'],
    ]);
    expect(s.verdict).toBe('cumple_obligatorios');
    expect(s.mandatoryMet).toBe(1);
    expect(s.mandatoryTotal).toBe(1);
  });
  it('sin criterios aplicables', () => {
    expect(sum([]).verdict).toBe('sin_criterios');
    expect(sum([[OBL, 'no_aplica']]).verdict).toBe('sin_criterios');
  });
  it('puntaje de deseables: cumple = 1, parcial = 0,5; no aplica no suma al máximo', () => {
    const s = sum([
      [OBL, 'cumple'],
      [DES, 'cumple'],
      [DES2, 'parcial'],
      [k('d3', 'inclusion', 'desirable'), 'no_aplica'],
    ]);
    expect(s.desirableScore).toBe(1.5);
    expect(s.desirableMax).toBe(2);
  });
});

describe('Spec 113 — C13: ajuste desactualizado', () => {
  const stale = (
    o: { autoStatusAtOverride: CriterionStatus; criterionVersion: number },
    c: { autoStatus: CriterionStatus; criterionVersion: number },
  ) => evaluator().isOverrideStale(o, c);

  it('vigente si no cambió nada', () => {
    expect(
      stale(
        { autoStatusAtOverride: 'parcial', criterionVersion: 2 },
        { autoStatus: 'parcial', criterionVersion: 2 },
      ),
    ).toBe(false);
  });
  it('desactualizado si cambió el automático', () => {
    expect(
      stale(
        { autoStatusAtOverride: 'parcial', criterionVersion: 2 },
        { autoStatus: 'cumple', criterionVersion: 2 },
      ),
    ).toBe(true);
  });
  it('desactualizado si cambió la versión del criterio', () => {
    expect(
      stale(
        { autoStatusAtOverride: 'parcial', criterionVersion: 2 },
        { autoStatus: 'parcial', criterionVersion: 3 },
      ),
    ).toBe(true);
  });
});
