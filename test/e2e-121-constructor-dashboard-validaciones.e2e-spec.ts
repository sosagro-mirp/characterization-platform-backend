/**
 * Spec 121 — Constructor de dashboard: validaciones, avisos y lecturas.
 * `spec/121_constructor_dashboard_validaciones_y_mcp.md`, criterios C1–C11 y C15.
 *
 * Escrito ANTES de la implementación (test-first): arranca en rojo. Los casos
 * marcados «(guarda)» describen un comportamiento que ya existe y que el spec
 * no debe romper; pueden pasar desde el inicio.
 *
 * ENTORNO: SOLO desarrollo (Neon `sosagro-dev`), NUNCA producción. La suite
 * escribe y borra por SQL, así que se niega a arrancar si no se declara el host
 * permitido y este no coincide con el de `DATABASE_URL`:
 *   E2E_DEV_DB_HOST=<host de sosagro-dev> pnpm test:e2e -- e2e-121
 *
 * Siembra sus propios datos (prefijo `E2E121`) y los borra en `afterAll`.
 */
import { randomUUID } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getOptionsToken } from '@nestjs/throttler';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import * as compat from '../src/dashboard/dashboard-chart-compat';
import { DashboardChartsService } from '../src/dashboard/dashboard-charts.service';
import { DashboardChartSource } from '../src/dashboard/entities/dashboard-chart-source.entity';

// ─── constantes ─────────────────────────────────────────────────────────────

const BASE = '/api/dashboard/builder';
const PUBLIC_CHARTS = '/api/dashboard/charts';
const RUN = randomUUID().slice(0, 8);
const PREFIX = `E2E121 ${RUN}`;
const CATEGORY_CODE = `E2E121${RUN}`;
const EMAIL = `e2e-121-${RUN}@test.local`;
const PASSWORD = 'E2eTest1234!';
const SURVEYS = 10;

const SETTINGS_INVALID = 'DASHBOARD_SETTINGS_INVALID';
const CHART_INCOMPATIBLE = 'DASHBOARD_CHART_INCOMPATIBLE';
const CATALOG_LINK_MISMATCH = 'CATALOG_LINK_MISMATCH';

const MONTHS = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

// ─── tipos del contrato ─────────────────────────────────────────────────────

interface HealthIssue {
  code: string;
  questionId: string | null;
}

interface ChartWarning {
  code: string;
  seriesKey: string;
  options: string[];
  questionIds: string[];
}

interface ChartBody {
  chartId: string;
  title: string;
  status: 'draft' | 'published';
  archivedAt: string | null;
  publishedAt: string | null;
  health: 'ok' | 'needs_review';
  settings: {
    optionsMismatchAck?: boolean;
    numericWithUnit?: { strategy?: string };
  } | null;
  series: { seriesKey: string; sources: { questionId: string }[] }[];
  healthIssues?: HealthIssue[];
  warnings?: ChartWarning[];
}

interface Bucket {
  id: string;
  count: number | null;
  suppressed: boolean;
}

interface PreviewBody {
  health: string;
  series: {
    answeredCount: number;
    suppressed: boolean;
    aggregation: { average?: number; buckets?: Bucket[] } | null;
  }[];
  excludedSources: { questionId: string; reason: string; code?: string }[];
  warnings?: ChartWarning[];
}

interface ServedBody {
  charts: {
    chartId: string;
    series: { aggregation: { average?: number } | null }[];
  }[];
}

/** Funciones puras que fija el contrato; se leen sin tipar porque aún no existen. */
const pure = compat as unknown as {
  catalogLinkMismatch?: (
    sources: {
      questionId: string;
      options: { text: string; metadataId: string | null }[];
    }[],
  ) => { options: string[]; questionIds: string[] } | null;
  validateChartKind: (input: {
    questionType: string;
    chartKind: string;
    combineMode: 'merge' | 'compare';
    optionTexts: string[];
    optionTextsBySource?: string[][];
  }) => { ok: boolean; reason?: string };
};

// ─── guarda de entorno ──────────────────────────────────────────────────────

/** Falla cerrada: sin un host de desarrollo declarado y coincidente, no se conecta. */
function assertDevelopmentDatabase(): void {
  const allowed = process.env.E2E_DEV_DB_HOST;
  // `ConfigModule.forRoot` ya cargó el `.env` al importar `AppModule`.
  const url = process.env.DATABASE_URL;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('e2e-121 no corre con NODE_ENV=production.');
  }
  if (!allowed || !url || new URL(url).hostname !== allowed) {
    throw new Error(
      'e2e-121 escribe por SQL: define E2E_DEV_DB_HOST con el host de la base de desarrollo; debe coincidir con el de DATABASE_URL.',
    );
  }
}

const okStatus = (res: { status: number; body: unknown }) => {
  if (![200, 201].includes(res.status)) {
    throw new Error(
      `Se esperaba 200 o 201 y llegó ${res.status}: ${JSON.stringify(res.body)}`,
    );
  }
};

// ─── suite ──────────────────────────────────────────────────────────────────

describe('Spec 121 — constructor de dashboard: validaciones y avisos (e2e)', () => {
  let app: INestApplication<App> | undefined;
  let ds: DataSource | undefined;
  let token: string;
  let categoryId: string;
  let instrumentId: string | undefined;
  let sectionId: string;
  let order = 0;

  const typeIds: Record<string, string> = {};
  const q: Record<string, string> = {};
  const opt: Record<string, Record<string, string>> = {};
  const surveyIds: string[] = [];
  const geo = { dep: '', town: '' };
  const crop = { x: '', y: '' };
  const farmIds: string[] = [];

  // ── helpers ───────────────────────────────────────────────────────────────

  const sql = <T = unknown>(text: string, params: unknown[] = []) =>
    ds!.query<T[]>(text, params);
  const http = () => request(app!.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${token}` });

  const merge = (questionIds: string[]) => [
    { seriesKey: 's1', label: 'Serie', questionIds },
  ];

  const body = (
    series: { seriesKey?: string; label: string; questionIds: string[] }[],
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    categoryId,
    title: `${PREFIX} ${randomUUID().slice(0, 6)}`,
    sourceKind: 'questions',
    chartKind: 'bars',
    combineMode: 'merge',
    audience: 'public',
    layout: 'normal',
    series,
    ...overrides,
  });

  const metricBody = (
    metricKey: string,
    chartKind: string,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    categoryId,
    title: `${PREFIX} métrica ${randomUUID().slice(0, 6)}`,
    sourceKind: 'entity_metric',
    metricKey,
    chartKind,
    audience: 'public',
    layout: 'normal',
    ...overrides,
  });

  const post = (payload: Record<string, unknown>) =>
    http().post(`${BASE}/charts`).set(auth()).send(payload);

  const create = async (
    payload: Record<string, unknown>,
  ): Promise<ChartBody> => {
    const res = await post(payload);
    okStatus(res);
    return res.body as ChartBody;
  };

  const get = async (chartId: string): Promise<ChartBody> => {
    const res = await http().get(`${BASE}/charts/${chartId}`).set(auth());
    okStatus(res);
    return res.body as ChartBody;
  };

  const list = async (): Promise<ChartBody[]> => {
    const res = await http()
      .get(`${BASE}/charts`)
      .query({ categoryId })
      .set(auth());
    okStatus(res);
    return res.body as ChartBody[];
  };

  const act = async (chartId: string, verb: string): Promise<ChartBody> => {
    const res = await http()
      .post(`${BASE}/charts/${chartId}/${verb}`)
      .set(auth());
    okStatus(res);
    return res.body as ChartBody;
  };

  const preview = async (
    chartId: string,
    query: Record<string, string> = {},
  ): Promise<PreviewBody> => {
    const res = await http()
      .get(`${BASE}/charts/${chartId}/preview`)
      .query(query)
      .set(auth());
    okStatus(res);
    return res.body as PreviewBody;
  };

  const served = async (): Promise<ServedBody> => {
    const res = await http()
      .get(PUBLIC_CHARTS)
      .query({ categoryId: CATEGORY_CODE });
    okStatus(res);
    return res.body as ServedBody;
  };

  const expectCode = (
    res: { status: number; body: unknown },
    code: string,
  ): void => {
    expect(res.status).toBe(400);
    expect((res.body as { code?: string }).code).toBe(code);
  };

  const chartsInCategory = async (): Promise<number> => {
    const rows = await sql<{ n: string }>(
      `SELECT COUNT(*) AS n FROM dashboard_charts WHERE category_id = $1`,
      [categoryId],
    );
    return Number(rows[0].n);
  };

  async function insertQuestion(
    key: string,
    type: string,
    text: string,
    options: { text: string; metadataId?: string }[] = [],
  ): Promise<void> {
    const rows = await sql<{ question_id: string }>(
      `INSERT INTO questions (question_id, section_id, text, type_id, is_required, "order")
       VALUES (gen_random_uuid(), $1, $2, $3, false, $4) RETURNING question_id`,
      [sectionId, text, typeIds[type], ++order],
    );
    q[key] = rows[0].question_id;
    opt[key] = {};
    for (const o of options) {
      const [row] = await sql<{ option_id: string }>(
        `INSERT INTO options_question (option_id, question_id, text, metadata_id)
         VALUES (gen_random_uuid(), $1, $2, $3) RETURNING option_id`,
        [q[key], o.text, o.metadataId ?? null],
      );
      opt[key][o.text] = row.option_id;
    }
  }

  async function answer(
    survey: number,
    key: string,
    value: { option?: string; numeric?: number; bool?: boolean },
  ): Promise<void> {
    await sql(
      `INSERT INTO responses (response_id, survey_id, question_id, option_id, numeric_value, boolean_value)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)`,
      [
        surveyIds[survey],
        q[key],
        value.option ? opt[key][value.option] : null,
        value.numeric ?? null,
        value.bool ?? null,
      ],
    );
  }

  /**
   * Deja la pregunta representativa con el `source_id` más alto: si la lectura
   * ordena por ese UUID, sale de última siempre, no al azar.
   */
  async function pushRepresentativeLast(chartId: string): Promise<void> {
    const rows = await sql<{ source_id: string; is_representative: boolean }>(
      `SELECT source_id, is_representative FROM dashboard_chart_sources WHERE chart_id = $1`,
      [chartId],
    );
    for (const row of rows) {
      const tail = randomUUID().slice(-12);
      await sql(
        `UPDATE dashboard_chart_sources SET source_id = $1 WHERE source_id = $2`,
        [
          row.is_representative
            ? `ffffffff-ffff-4fff-bfff-${tail}`
            : `00000000-0000-4000-8000-${tail}`,
          row.source_id,
        ],
      );
    }
  }

  const normalized = (questionIds: string[]) =>
    body(merge(questionIds), {
      chartKind: 'histogram-normalized',
      settings: {
        numericWithUnit: {
          strategy: 'normalize',
          targetUnit: 'ha',
          factors: { ha: 1, m2: 0.0001 },
        },
      },
    });

  // ── montaje ───────────────────────────────────────────────────────────────

  beforeAll(async () => {
    assertDevelopmentDatabase();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(getOptionsToken())
      .useValue([{ ttl: 60_000, limit: 100_000 }])
      .compile();
    const nestApp: INestApplication<App> =
      moduleFixture.createNestApplication();
    nestApp.setGlobalPrefix('api');
    nestApp.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await nestApp.init();
    app = nestApp;
    ds = moduleFixture.get(DataSource);

    await sql(
      `INSERT INTO users (user_id, name, last_name, email, password, role_id, must_change_password)
       SELECT gen_random_uuid(), 'E2E 121', 'E2E', $1, $2, role_id, false
         FROM roles WHERE name = 'admin'`,
      [EMAIL, await bcrypt.hash(PASSWORD, 10)],
    );
    const login = await http()
      .post('/api/auth/login')
      .send({ email: EMAIL, password: PASSWORD })
      .expect(200);
    token = (login.body as { accessToken: string }).accessToken;

    for (const t of await sql<{ type_id: string; name: string }>(
      `SELECT type_id, name FROM types_of_questions`,
    )) {
      typeIds[t.name] = t.type_id;
    }

    const [instrument] = await sql<{ instrument_id: string }>(
      `INSERT INTO instruments (instrument_id, name, version, publish_date, is_active, code)
       VALUES (gen_random_uuid(), $1, 1, CURRENT_DATE, true, $2) RETURNING instrument_id`,
      [`${PREFIX} instrumento`, CATEGORY_CODE],
    );
    instrumentId = instrument.instrument_id;
    const [section] = await sql<{ section_id: string }>(
      `INSERT INTO sections (section_id, name, "order", instrument_id)
       VALUES (gen_random_uuid(), $1, 1, $2) RETURNING section_id`,
      [`${PREFIX} sección`, instrumentId],
    );
    sectionId = section.section_id;

    const texts = (...t: string[]) => t.map((text) => ({ text }));
    const units = texts('ha', 'm2');
    await insertQuestion('nwuA', 'numeric_with_unit', `Medida A ${RUN}`, units);
    await insertQuestion('nwuB', 'numeric_with_unit', `Medida B ${RUN}`, units);
    for (const key of ['yn1', 'yn2', 'yn3']) {
      await insertQuestion(key, 'yes_no', `¿Usa ${key}? ${RUN}`);
    }
    await insertQuestion(
      'dep',
      'single_choice',
      `Departamento ${RUN}`,
      texts('Antioquia', 'Caldas'),
    );
    await insertQuestion(
      'plain',
      'single_choice',
      `Color ${RUN}`,
      texts('Rojo', 'Verde'),
    );
    await insertQuestion(
      'donA',
      'single_choice',
      `Grupo A ${RUN}`,
      texts('A1', 'A2', 'A3', 'A4'),
    );
    await insertQuestion(
      'donB',
      'single_choice',
      `Grupo B ${RUN}`,
      texts('B1', 'B2', 'B3', 'B4'),
    );
    await insertQuestion(
      'months',
      'multiple_choice',
      `Meses ${RUN}`,
      texts(...MONTHS),
    );
    await insertQuestion(
      'tools',
      'multiple_choice',
      `Herramientas ${RUN}`,
      texts('Pala', 'Machete'),
    );
    await insertQuestion('linked', 'single_choice', `Cultivo 1 ${RUN}`, [
      { text: 'Café', metadataId: randomUUID() },
      { text: 'Cacao', metadataId: randomUUID() },
    ]);
    await insertQuestion(
      'unlinked',
      'single_choice',
      `Cultivo 2 ${RUN}`,
      texts('Café', 'Cacao'),
    );
    for (const key of ['homA', 'homB']) {
      await insertQuestion(key, 'single_choice', `Municipio ${key} ${RUN}`, [
        { text: 'Granada', metadataId: randomUUID() },
      ]);
    }
    // Texto de dato sensible (`PRIVATE_ONLY_TEXT_PATTERNS`): solo audiencia privada.
    await insertQuestion('sensitive', 'yes_no', `Área total del predio ${RUN}`);
    await insertQuestion('mutable', 'yes_no', `¿Cambia? ${RUN}`);

    for (let i = 0; i < SURVEYS; i++) {
      const [row] = await sql<{ survey_id: string }>(
        `INSERT INTO surveys (survey_id, sincronized) VALUES (gen_random_uuid(), true) RETURNING survey_id`,
      );
      surveyIds.push(row.survey_id);
      await sql(
        `INSERT INTO surveys_instruments (survey_id, instrument_id) VALUES ($1, $2)`,
        [row.survey_id, instrumentId],
      );
      // La misma encuesta responde ambas medidas con valores muy distintos.
      await answer(i, 'nwuB', { option: 'ha', numeric: 100 });
      await answer(i, 'nwuA', { option: 'ha', numeric: 1 });
      for (const key of ['yn1', 'yn2', 'yn3', 'mutable']) {
        await answer(i, key, { bool: i < 5 });
      }
      await answer(i, 'linked', { option: 'Café' });
    }

    // C11: 11 fincas con X; las 6 primeras también con Y.
    const name = (what: string) => `${PREFIX} ${what}`;
    geo.dep = (
      await sql<{ id: string }>(
        `INSERT INTO departments (department_id, name) VALUES (gen_random_uuid(), $1) RETURNING department_id AS id`,
        [name('departamento')],
      )
    )[0].id;
    geo.town = (
      await sql<{ id: string }>(
        `INSERT INTO towns (town_id, name, department_id) VALUES (gen_random_uuid(), $1, $2) RETURNING town_id AS id`,
        [name('municipio'), geo.dep],
      )
    )[0].id;
    for (const key of ['x', 'y'] as const) {
      crop[key] = (
        await sql<{ id: string }>(
          `INSERT INTO types_of_crops (crop_id, name) VALUES (gen_random_uuid(), $1) RETURNING crop_id AS id`,
          [name(`cultivo ${key}`)],
        )
      )[0].id;
    }
    for (let i = 0; i < 11; i++) {
      const [farm] = await sql<{ farm_id: string }>(
        `INSERT INTO farms (farm_id, name, town_id) VALUES (gen_random_uuid(), $1, $2) RETURNING farm_id`,
        [name(`finca ${i}`), geo.town],
      );
      farmIds.push(farm.farm_id);
      for (const cropId of i < 6 ? [crop.x, crop.y] : [crop.x]) {
        await sql(
          `INSERT INTO farms_crops (farm_crop_id, farm_id, crop_id) VALUES (gen_random_uuid(), $1, $2)`,
          [farm.farm_id, cropId],
        );
      }
    }

    const category = await http()
      .post(`${BASE}/categories`)
      .set(auth())
      .send({ code: CATEGORY_CODE, name: `${PREFIX} categoría` })
      .expect(201);
    categoryId = (category.body as { categoryId: string }).categoryId;
  }, 180_000);

  afterAll(async () => {
    if (ds) {
      const charts = `SELECT c.chart_id FROM dashboard_charts c
        JOIN dashboard_categories k ON k.category_id = c.category_id WHERE k.code = $1`;
      for (const table of [
        'dashboard_chart_events',
        'dashboard_chart_sources',
        'dashboard_charts',
      ]) {
        await sql(`DELETE FROM ${table} WHERE chart_id IN (${charts})`, [
          CATEGORY_CODE,
        ]);
      }
      await sql(`DELETE FROM dashboard_categories WHERE code = $1`, [
        CATEGORY_CODE,
      ]);
      await sql(`DELETE FROM farms_crops WHERE farm_id = ANY($1::uuid[])`, [
        farmIds,
      ]);
      await sql(`DELETE FROM farms WHERE farm_id = ANY($1::uuid[])`, [farmIds]);
      await sql(`DELETE FROM types_of_crops WHERE name LIKE $1`, [
        `${PREFIX}%`,
      ]);
      await sql(`DELETE FROM towns WHERE name LIKE $1`, [`${PREFIX}%`]);
      await sql(`DELETE FROM departments WHERE name LIKE $1`, [`${PREFIX}%`]);
      for (const table of ['responses', 'surveys_instruments', 'surveys']) {
        await sql(`DELETE FROM ${table} WHERE survey_id = ANY($1::uuid[])`, [
          surveyIds,
        ]);
      }
      if (instrumentId) {
        const questions = `SELECT question_id FROM questions WHERE section_id IN (
          SELECT section_id FROM sections WHERE instrument_id = $1)`;
        await sql(
          `DELETE FROM options_question WHERE question_id IN (${questions})`,
          [instrumentId],
        );
        await sql(
          `DELETE FROM questions WHERE section_id IN (
             SELECT section_id FROM sections WHERE instrument_id = $1)`,
          [instrumentId],
        );
        await sql(`DELETE FROM sections WHERE instrument_id = $1`, [
          instrumentId,
        ]);
        await sql(`DELETE FROM instruments WHERE instrument_id = $1`, [
          instrumentId,
        ]);
      }
      await sql(`DELETE FROM users WHERE email = $1`, [EMAIL]);
    }
    await app?.close();
  }, 120_000);

  // ── C1 ────────────────────────────────────────────────────────────────────

  describe('C1 — estrategia de unidades por defecto', () => {
    it.each([
      ['sin settings', undefined],
      ['con settings vacío', {}],
    ])(
      'C1: crear histogram-by-unit %s guarda y devuelve by_unit',
      async (_label, settings) => {
        const chart = await create(
          body(merge([q.nwuA]), {
            chartKind: 'histogram-by-unit',
            ...(settings ? { settings } : {}),
          }),
        );
        expect(chart.settings?.numericWithUnit).toEqual({
          strategy: 'by_unit',
        });
        const [row] = await sql<{ settings: ChartBody['settings'] }>(
          `SELECT settings FROM dashboard_charts WHERE chart_id = $1`,
          [chart.chartId],
        );
        expect(row.settings?.numericWithUnit).toEqual({ strategy: 'by_unit' });
      },
    );

    it('C1 (guarda): la vista previa sin estrategia responde con datos', async () => {
      const res = await http()
        .post(`${BASE}/preview`)
        .set(auth())
        .send(body(merge([q.nwuA]), { chartKind: 'histogram-by-unit' }));
      okStatus(res);
      expect((res.body as PreviewBody).series[0].answeredCount).toBe(SURVEYS);
    });

    it('C1 (guarda): histogram-normalized sin estrategia y un objeto sin strategy siguen dando 400', async () => {
      await post(
        body(merge([q.nwuA]), { chartKind: 'histogram-normalized' }),
      ).expect(400);
      await post(
        body(merge([q.nwuA]), {
          chartKind: 'histogram-by-unit',
          settings: { numericWithUnit: {} },
        }),
      ).expect(400);
    });
  });

  // ── C2 ────────────────────────────────────────────────────────────────────

  it('C2: una fila guardada sin estrategia se lee con by_unit, no se modifica al leer y se publica', async () => {
    const { chartId } = await create(
      body(merge([q.nwuA]), {
        chartKind: 'histogram-by-unit',
        settings: { numericWithUnit: { strategy: 'by_unit' } },
      }),
    );
    await sql(
      `UPDATE dashboard_charts SET settings = '{}' WHERE chart_id = $1`,
      [chartId],
    );

    expect((await get(chartId)).settings?.numericWithUnit?.strategy).toBe(
      'by_unit',
    );
    const listed = (await list()).find((c) => c.chartId === chartId);
    expect(listed?.settings?.numericWithUnit?.strategy).toBe('by_unit');
    const [row] = await sql<{ settings: unknown }>(
      `SELECT settings FROM dashboard_charts WHERE chart_id = $1`,
      [chartId],
    );
    expect(row.settings).toEqual({});

    expect((await act(chartId, 'publish')).status).toBe('published');
  });

  // ── C3 ────────────────────────────────────────────────────────────────────

  describe('C3 — settings que no aplican', () => {
    it('C3: numericWithUnit enviado para otro tipo responde 400 con código y no guarda', async () => {
      const before = await chartsInCategory();
      const res = await post(
        body(merge([q.yn1]), {
          chartKind: 'donut',
          settings: { numericWithUnit: { strategy: 'by_unit' } },
        }),
      );
      expectCode(res, SETTINGS_INVALID);
      expect(await chartsInCategory()).toBe(before);
    });

    it('C3: settings no vacío en una métrica responde 400 con código y no guarda', async () => {
      const before = await chartsInCategory();
      for (const settings of [
        { optionsMismatchAck: true },
        { numericWithUnit: { strategy: 'by_unit' } },
        { cualquierCosa: true },
      ]) {
        expectCode(
          await post(metricBody('farms_by_crop', 'bars', { settings })),
          SETTINGS_INVALID,
        );
      }
      expect(await chartsInCategory()).toBe(before);
    });

    it('C3 (guarda): una métrica con settings vacío se crea', async () => {
      await create(metricBody('farms_by_crop', 'bars', { settings: {} }));
    });

    it('C3: los demás errores de settings también llevan el código', async () => {
      for (const settings of [
        { cualquierCosa: true },
        { optionsMismatchAck: 'sí' },
        { numericWithUnit: { strategy: 'otra' } },
      ]) {
        expectCode(
          await post(
            body(merge([q.nwuA]), {
              chartKind: 'histogram-by-unit',
              settings,
            }),
          ),
          SETTINGS_INVALID,
        );
      }
    });

    it('C3: un PATCH del título limpia los restos guardados; enviarlos en el PATCH responde 400', async () => {
      const leftovers = { numericWithUnit: { strategy: 'by_unit' } };
      const question = await create(
        body(merge([q.yn1]), { chartKind: 'donut' }),
      );
      const metric = await create(metricBody('farms_by_crop', 'bars'));
      for (const { chartId } of [question, metric]) {
        await sql(
          `UPDATE dashboard_charts SET settings = $1 WHERE chart_id = $2`,
          [JSON.stringify(leftovers), chartId],
        );
        const res = await http()
          .patch(`${BASE}/charts/${chartId}`)
          .set(auth())
          .send({ title: `${PREFIX} renombrado` });
        expect(res.status).toBe(200);
        const [row] = await sql<{ settings: Record<string, unknown> }>(
          `SELECT settings FROM dashboard_charts WHERE chart_id = $1`,
          [chartId],
        );
        expect(row.settings).not.toHaveProperty('numericWithUnit');

        expectCode(
          await http()
            .patch(`${BASE}/charts/${chartId}`)
            .set(auth())
            .send({ settings: leftovers }),
          SETTINGS_INVALID,
        );
      }
    });
  });

  // ── C4 ────────────────────────────────────────────────────────────────────

  describe('C4 — seriesKey', () => {
    const compare = { chartKind: 'yes-percent-bars', combineMode: 'compare' };

    it('C4: una serie sin clave no choca con una enviada', async () => {
      const chart = await create(
        body(
          [
            { seriesKey: 's2', label: 'Enviada', questionIds: [q.yn1] },
            { label: 'Sin clave', questionIds: [q.yn2] },
          ],
          compare,
        ),
      );
      expect(chart.series.map((s) => s.seriesKey)).toEqual(['s2', 's1']);
    });

    it('C4: quitar la primera serie y agregar otra al editar no choca', async () => {
      const chart = await create(
        body(
          [
            { label: 'Uno', questionIds: [q.yn1] },
            { label: 'Dos', questionIds: [q.yn2] },
          ],
          compare,
        ),
      );
      const res = await http()
        .patch(`${BASE}/charts/${chart.chartId}`)
        .set(auth())
        .send({
          series: [
            {
              seriesKey: chart.series[1].seriesKey,
              label: 'Dos',
              questionIds: [q.yn2],
            },
            { label: 'Tres', questionIds: [q.yn3] },
          ],
        });
      okStatus(res);
      const keys = (res.body as ChartBody).series.map((s) => s.seriesKey);
      expect(new Set(keys).size).toBe(2);
    });

    it('C4 (guarda): dos claves enviadas iguales siguen dando 400', async () => {
      await post(
        body(
          [
            { seriesKey: 'a', label: 'A', questionIds: [q.yn1] },
            { seriesKey: 'a', label: 'B', questionIds: [q.yn2] },
          ],
          compare,
        ),
      ).expect(400);
    });
  });

  // ── C5 ────────────────────────────────────────────────────────────────────

  describe('C5 — condición «solo si» sobre toda la serie', () => {
    it.each([
      ['mapa', 'map', 'dep', 'plain'],
      ['calendario', 'harvest-calendar', 'months', 'tools'],
      ['dona con más de 6 opciones en total', 'donut', 'donA', 'donB'],
    ])(
      'C5: %s se rechaza en cualquier orden de las preguntas',
      async (_label, chartKind, first, second) => {
        for (const ids of [
          [q[first], q[second]],
          [q[second], q[first]],
        ]) {
          expectCode(
            await post(
              body(merge(ids), {
                chartKind,
                settings: { optionsMismatchAck: true },
              }),
            ),
            CHART_INCOMPATIBLE,
          );
        }
      },
    );

    it('C5: validateChartKind evalúa optionTextsBySource', () => {
      const base = {
        questionType: 'single_choice',
        chartKind: 'map',
        combineMode: 'merge' as const,
        optionTexts: ['Antioquia'],
      };
      expect(
        pure.validateChartKind({
          ...base,
          optionTextsBySource: [['Antioquia'], ['Caldas', 'Otros']],
        }).ok,
      ).toBe(true);
      expect(
        pure.validateChartKind({
          ...base,
          optionTextsBySource: [['Antioquia'], ['Rojo']],
        }).ok,
      ).toBe(false);
    });
  });

  // ── C6 ────────────────────────────────────────────────────────────────────

  it('C6: listar varios gráficos lee fuentes y preguntas una sola vez, con la salud de la ficha', async () => {
    for (const key of ['yn1', 'yn2', 'yn3']) {
      await create(body(merge([q[key]]), { chartKind: 'donut' }));
    }
    const loadQuestions = jest.spyOn(
      app!.get(DashboardChartsService),
      'loadQuestions',
    );
    const findSources = jest.spyOn(
      app!.get<Repository<DashboardChartSource>>(
        getRepositoryToken(DashboardChartSource),
      ),
      'find',
    );
    let charts: ChartBody[];
    let questionReads: number;
    let sourceReads: number;
    try {
      charts = await list();
      questionReads = loadQuestions.mock.calls.length;
      sourceReads = findSources.mock.calls.length;
    } finally {
      loadQuestions.mockRestore();
      findSources.mockRestore();
    }
    expect(charts.length).toBeGreaterThanOrEqual(3);
    expect(questionReads).toBeLessThanOrEqual(1);
    expect(sourceReads).toBe(1);
    for (const chart of charts.slice(0, 3)) {
      expect(chart.health).toBe((await get(chart.chartId)).health);
    }
  });

  // ── C7 ────────────────────────────────────────────────────────────────────

  describe('C7 — orden de las fuentes', () => {
    it('C7: la primera pregunta elegida es la representativa al leer y al duplicar', async () => {
      const { chartId } = await create(
        body(merge([q.yn2, q.yn1]), { chartKind: 'donut' }),
      );
      await pushRepresentativeLast(chartId);
      expect((await get(chartId)).series[0].sources[0].questionId).toBe(q.yn2);

      const copy = await act(chartId, 'duplicate');
      const rows = await sql<{ question_id: string }>(
        `SELECT question_id FROM dashboard_chart_sources WHERE chart_id = $1 AND is_representative`,
        [copy.chartId],
      );
      expect(rows.map((r) => r.question_id)).toEqual([q.yn2]);
    });

    it('C7: al normalizar se usa el valor de la primera pregunta, en la vista previa y al servir', async () => {
      // Toda encuesta responde A = 1 ha y B = 100 ha: el promedio delata cuál se tomó.
      const expected = new Map<string, number>();
      for (const [ids, average] of [
        [[q.nwuA, q.nwuB], 1],
        [[q.nwuB, q.nwuA], 100],
      ] as [string[], number][]) {
        const { chartId } = await create(normalized(ids));
        await pushRepresentativeLast(chartId);
        await act(chartId, 'publish');
        expected.set(chartId, average);
      }
      const { charts } = await served();
      for (const [chartId, average] of expected) {
        const { series } = await preview(chartId);
        expect(series[0].answeredCount).toBe(SURVEYS);
        expect(series[0].aggregation?.average).toBe(average);
        const chart = charts.find((c) => c.chartId === chartId);
        expect(chart?.series[0].aggregation?.average).toBe(average);
      }
    });
  });

  // ── C8 ────────────────────────────────────────────────────────────────────

  describe('C8 — causa de «requiere revisión»', () => {
    it('C8: un gráfico sano devuelve healthIssues vacío', async () => {
      const chart = await create(body(merge([q.yn1]), { chartKind: 'donut' }));
      expect(chart.health).toBe('ok');
      expect(chart.healthIssues).toEqual([]);
    });

    it('C8: público con fuente solo privada → private_only, sin texto de la política', async () => {
      const { chartId } = await create(
        body(merge([q.sensitive]), { chartKind: 'donut', audience: 'private' }),
      );
      await sql(
        `UPDATE dashboard_charts SET audience = 'public' WHERE chart_id = $1`,
        [chartId],
      );
      const chart = await get(chartId);
      expect(chart.health).toBe('needs_review');
      expect(chart.healthIssues).toEqual([
        { code: 'private_only', questionId: q.sensitive },
      ]);
      const { excludedSources } = await preview(chartId);
      expect(excludedSources[0].code).toBe('private_only');
      // El motivo se conserva en la vista previa, nunca en el cuerpo del gráfico.
      expect(excludedSources[0].reason).toEqual(expect.any(String));
      expect(JSON.stringify(chart)).not.toContain(excludedSources[0].reason);
      expect(JSON.stringify(chart)).not.toMatch(/"(\w*[rR]eason)"/);
    });

    it('C8: métrica solo privada en público → private_only sin pregunta', async () => {
      const { chartId } = await create(
        metricBody('farm_area_distribution', 'histogram', {
          audience: 'private',
        }),
      );
      await sql(
        `UPDATE dashboard_charts SET audience = 'public' WHERE chart_id = $1`,
        [chartId],
      );
      expect((await get(chartId)).healthIssues).toEqual([
        { code: 'private_only', questionId: null },
      ]);
    });

    it('C8: pregunta bloqueada → blocked; cambiada de tipo → type_changed', async () => {
      const { chartId } = await create(
        body(merge([q.mutable]), { chartKind: 'donut' }),
      );
      const issue = async () => (await get(chartId)).healthIssues;
      try {
        await sql(
          `UPDATE questions SET system_field = 'farmer.phone' WHERE question_id = $1`,
          [q.mutable],
        );
        expect(await issue()).toEqual([
          { code: 'blocked', questionId: q.mutable },
        ]);
        await sql(
          `UPDATE questions SET system_field = NULL, type_id = $1 WHERE question_id = $2`,
          [typeIds.numeric, q.mutable],
        );
        expect(await issue()).toEqual([
          { code: 'type_changed', questionId: q.mutable },
        ]);
      } finally {
        await sql(
          `UPDATE questions SET system_field = NULL, type_id = $1 WHERE question_id = $2`,
          [typeIds.yes_no, q.mutable],
        );
      }
    });

    it('C8: un gráfico sin fuentes → no_sources', async () => {
      const { chartId } = await create(
        body(merge([q.yn1]), { chartKind: 'donut' }),
      );
      await sql(`DELETE FROM dashboard_chart_sources WHERE chart_id = $1`, [
        chartId,
      ]);
      expect((await get(chartId)).healthIssues).toEqual([
        { code: 'no_sources', questionId: null },
      ]);
    });
  });

  // ── C9 ────────────────────────────────────────────────────────────────────

  describe('C9 — archivar y restaurar dejan borrador', () => {
    it('C9: archivar un publicado lo deja en borrador y restaurarlo no lo devuelve al dashboard', async () => {
      const { chartId } = await create(
        body(merge([q.yn1]), { chartKind: 'donut' }),
      );
      const isServed = async () =>
        (await served()).charts.some((c) => c.chartId === chartId);
      await act(chartId, 'publish');
      expect(await isServed()).toBe(true);

      const archived = await act(chartId, 'archive');
      expect(archived.status).toBe('draft');
      expect(archived.archivedAt).not.toBeNull();
      expect(archived.publishedAt).not.toBeNull();

      const restored = await act(chartId, 'restore');
      expect(restored.status).toBe('draft');
      expect(restored.archivedAt).toBeNull();
      expect(await isServed()).toBe(false);

      await act(chartId, 'publish');
      expect(await isServed()).toBe(true);
    });

    it('C9: el evento archived registra si estaba publicado', async () => {
      for (const published of [true, false]) {
        const { chartId } = await create(
          body(merge([q.yn1]), { chartKind: 'donut' }),
        );
        if (published) await act(chartId, 'publish');
        await act(chartId, 'archive');
        const res = await http()
          .get(`${BASE}/charts/${chartId}/events`)
          .set(auth())
          .expect(200);
        const event = (
          res.body as { eventType: string; summary: Record<string, unknown> }[]
        ).find((e) => e.eventType === 'archived');
        expect(event?.summary).toEqual({ wasPublished: published });
      }
    });

    it('C9: un gráfico archivado como publicado antes del spec se restaura en borrador', async () => {
      const { chartId } = await create(
        body(merge([q.yn1]), { chartKind: 'donut' }),
      );
      await sql(
        `UPDATE dashboard_charts SET status = 'published', archived_at = NOW() WHERE chart_id = $1`,
        [chartId],
      );
      expect((await act(chartId, 'restore')).status).toBe('draft');
    });
  });

  // ── C10 ───────────────────────────────────────────────────────────────────

  describe('C10 — aviso de enlace al catálogo', () => {
    const expectMismatch = (warnings: ChartWarning[] | undefined) => {
      expect(warnings).toHaveLength(1);
      const [warning] = warnings!;
      expect(warning.code).toBe(CATALOG_LINK_MISMATCH);
      expect(warning.seriesKey).toBe('s1');
      expect([...warning.options].sort()).toEqual(['Cacao', 'Café']);
      expect(warning.questionIds).toEqual([q.unlinked]);
    };

    it('C10: fusionar opciones enlazadas y sin enlazar avisa al guardar y en las vistas previas', async () => {
      const payload = body(merge([q.linked, q.unlinked]));
      const draft = await http()
        .post(`${BASE}/preview`)
        .set(auth())
        .send(payload);
      okStatus(draft);
      expectMismatch((draft.body as PreviewBody).warnings);

      const chart = await create(payload);
      expectMismatch(chart.warnings);
      expect(chart.health).toBe('ok');
      expectMismatch((await preview(chart.chartId)).warnings);
    });

    it('C10: sin mezcla, o con homónimos enlazados, no hay aviso', async () => {
      for (const ids of [[q.linked], [q.unlinked], [q.homA, q.homB]]) {
        expect((await create(body(merge(ids)))).warnings).toEqual([]);
      }
    });

    it('C10: catalogLinkMismatch solo mira textos presentes en ambas preguntas', () => {
      expect(pure.catalogLinkMismatch).toEqual(expect.any(Function));
      const check = pure.catalogLinkMismatch!;
      const option = (text: string, metadataId: string | null) => ({
        text,
        metadataId,
      });
      expect(
        check([
          { questionId: 'a', options: [option('Café', '1')] },
          { questionId: 'b', options: [option('Otros', null)] },
        ]),
      ).toBeNull();
      expect(
        check([
          { questionId: 'a', options: [option('Café', '1')] },
          {
            questionId: 'b',
            options: [option('Café', null), option('Otros', null)],
          },
        ]),
      ).toEqual({ options: ['Café'], questionIds: ['b'] });
    });
  });

  // ── C11 ───────────────────────────────────────────────────────────────────

  describe('C11 — filtro de cultivo de las unidades productivas', () => {
    const run = async (metricKey: string, query: Record<string, string>) => {
      const { chartId } = await create(metricBody(metricKey, 'bars'));
      const [series] = (await preview(chartId, query)).series;
      return {
        total: series.answeredCount,
        counts: Object.fromEntries(
          (series.aggregation?.buckets ?? []).map((b) => [b.id, b.count]),
        ),
      };
    };

    it('C11: con cropId cuenta solo las unidades de ese cultivo, igual que por departamento', async () => {
      const byCrop = await run('production_units_by_crop', { cropId: crop.x });
      expect(byCrop.counts).toEqual({ [crop.x]: 11 });
      expect(byCrop.total).toBe(11);
      const byDepartment = await run('production_units_by_department', {
        cropId: crop.x,
      });
      expect(byCrop.total).toBe(byDepartment.total);
    });

    it('C11 (guarda): sin cropId no cambia, y farms_by_crop conserva el criterio de finca', async () => {
      const both = { [crop.x]: 11, [crop.y]: 6 };
      const units = await run('production_units_by_crop', {
        departmentId: geo.dep,
      });
      expect(units).toEqual({ total: 17, counts: both });
      const farms = await run('farms_by_crop', { cropId: crop.x });
      expect(farms).toEqual({ total: 11, counts: both });
    });
  });

  // ── C15 ───────────────────────────────────────────────────────────────────

  it('C15 (guarda): el dashboard público no expone healthIssues ni warnings', async () => {
    const { chartId } = await create(body(merge([q.linked, q.unlinked])));
    await act(chartId, 'publish');
    const response = await served();
    expect(response.charts.map((c) => c.chartId)).toContain(chartId);
    expect(JSON.stringify(response)).not.toMatch(/"(healthIssues|warnings)"/);
  });
});
