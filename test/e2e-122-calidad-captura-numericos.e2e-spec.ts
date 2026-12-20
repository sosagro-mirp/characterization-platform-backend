/**
 * Spec 122 — calidad de captura numérica: rangos, «No sabe» y número con unidad.
 * `spec/122_calidad_captura_numericos.md`. NACEN EN ROJO. Criterios C1–C18
 * (C19–C25 viven en frontend, móvil y MCP).
 *
 * ENTORNO: SOLO desarrollo (Neon `sosagro-dev`), NUNCA producción: la guarda de
 * `beforeAll` aborta antes de conectarse si `DATABASE_URL` no está declarada como
 * desarrollo en `SYNC_DEV_DATABASE_HOSTS`. Correr con `--runInBand`. Todo lleva el
 * prefijo `Spec122 … ${RUN}` / `e2e-122` y se elimina en `afterAll` por SQL.
 *
 * Montaje: instrumento, encuestas y respuestas «ya sincronizadas» se crean por
 * SQL, como en los e2e 118 y 119. Los rangos se cargan por SQL sobre las columnas
 * nuevas; mientras no existan, el montaje avisa y sigue, para que cada caso falle
 * por su propia afirmación. Los módulos puros que aún no existen se cargan dentro
 * de cada caso.
 */

import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getOptionsToken } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { AppModule } from '../src/app.module';
import { applyPlan } from '../src/database/instrument-sync/apply';
import { exportManifest } from '../src/database/instrument-sync/export';
import { contentHash } from '../src/database/instrument-sync/hash';
import { buildPlan } from '../src/database/instrument-sync/plan';
import { looksLikeProduction } from '../src/database/instrument-sync/target-guard';
import type {
  InstrumentManifest,
  ManifestOption,
  ManifestQuestion,
} from '../src/database/instrument-sync/types';

jest.setTimeout(240_000);

const PASSWORD = 'E2eTest1234!';
const PREFIX = 'e2e-122';
const RUN = Date.now().toString().slice(-6);
const NAME = (s: string) => `Spec122 ${s} ${RUN}`;
const REASON = 'Error de digitación confirmado con el productor';

type Body = Record<string, unknown>;
type Auth = Record<string, string>;
type Role = 'admin' | 'researcher' | 'pollster';

interface NumericRange {
  hardMin: number | null;
  hardMax: number | null;
  softMin: number | null;
  softMax: number | null;
}
const range = (
  hardMin: number | null,
  hardMax: number | null,
  softMin: number | null,
  softMax: number | null,
): NumericRange => ({ hardMin, hardMax, softMin, softMax });

const AGE = range(10, 110, 18, 90);
const PH = range(2, 12, 4, 8);
const KG = range(0, 8000, 300, 4000);
const CARGAS = range(0, 64, 2.4, 32);

interface NumericRangeModule {
  classifyNumericValue: (
    value: number,
    r: NumericRange | null,
  ) => 'ok' | 'unusual' | 'impossible';
  validateNumericRange: (r: Partial<NumericRange>) => string | null;
  normalizeNumericRange: (
    r: Partial<NumericRange> | null | undefined,
  ) => NumericRange | null;
  supportsNumericQuality: (type: string, systemField: string | null) => boolean;
}
/** El módulo no existe hasta la Fase 1: se carga por caso, no al importar. */
function numericRangeModule(): NumericRangeModule {
  const path = '../src/questions/numeric-range';
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(path) as NumericRangeModule;
}

interface StoredResponse {
  response_id: string;
  numeric_value: number | null;
  option_id: string | null;
  text_value: string | null;
  boolean_value: boolean | null;
  // Columnas del spec 122: `undefined` mientras no exista la migración.
  dont_know?: boolean;
  range_flag?: string | null;
  range_confirmed?: boolean;
}
interface QuestionView {
  questionId: string;
  text: string;
  numericRange?: NumericRange | null;
  allowDontKnow?: boolean;
  options: {
    optionId: string;
    text: string;
    numericRange?: NumericRange | null;
  }[];
}
interface StructureBody {
  sections: { questions: QuestionView[] }[];
}
interface ResponseView {
  questionId: string;
  numericValue: number | null;
  optionText: string | null;
  dontKnow?: boolean;
  rangeFlag?: string | null;
  rangeConfirmed?: boolean;
}
interface ResponsesBody {
  correctionRevision: number;
  responses: ResponseView[];
}
interface CorrectionView {
  before: { numericValue: number | null; dontKnow?: boolean } | null;
  after: { numericValue: number | null; dontKnow?: boolean } | null;
}

/** Carga de `exceljs` en runtime, igual que los e2e 098 y 118. */
interface WorkbookLike {
  xlsx: { load(data: ArrayBuffer): Promise<unknown> };
  worksheets: {
    eachRow(
      cb: (row: {
        eachCell(cb: (cell: { text: string }, col: number) => void): void;
      }) => void,
    ): void;
  }[];
}
function newWorkbook(): WorkbookLike {
  const moduleName = 'exceljs';
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const excel = require(moduleName) as { Workbook: new () => WorkbookLike };
  return new excel.Workbook();
}

class Rollback extends Error {}

describe('Spec 122 — calidad de captura numérica (e2e)', () => {
  let app: INestApplication<App> | undefined;
  let ds: DataSource;
  const tokens: Partial<Record<Role, string>> = {};
  const userIds: Partial<Record<Role, string>> = {};

  let instrumentId: string;
  let sectionId: string;
  let departmentId: string;
  let farmId: string;
  let farmerId: string;
  let consentDocumentId: string;
  const instrumentIds: string[] = [];
  const surveyIds: string[] = [];
  const q: Record<string, string> = {};
  const o: Record<string, string> = {};

  const http = () => request(app!.getHttpServer());
  const auth = (role: Role = 'researcher'): Auth => ({
    Authorization: `Bearer ${tokens[role]}`,
  });
  const one = async (sql: string, params: unknown[] = []): Promise<string> =>
    (await ds.query<{ id: string }[]>(sql, params))[0].id;
  const codeOf = (res: request.Response) =>
    (res.body as { code?: string }).code;

  const addQuestion = (
    type: string,
    text: string,
    extra: { systemField?: string; required?: boolean } = {},
  ) =>
    one(
      `INSERT INTO questions (question_id, section_id, text, type_id, is_required, "order", system_field)
       SELECT gen_random_uuid(), $1, $2, type_id, $3, 1, $4
         FROM types_of_questions WHERE name = $5 RETURNING question_id AS id`,
      [
        sectionId,
        NAME(text),
        extra.required ?? false,
        extra.systemField ?? null,
        type,
      ],
    );
  const addOption = (questionId: string, text: string) =>
    one(
      `INSERT INTO options_question (option_id, text, question_id)
       VALUES (gen_random_uuid(), $1, $2) RETURNING option_id AS id`,
      [text, questionId],
    );
  const addSurvey = async (
    over: {
      withFarm?: boolean;
      withFarmer?: boolean;
      extracted?: boolean;
    } = {},
  ) => {
    const id = await one(
      `INSERT INTO surveys (survey_id, sincronized, origin, farm_id, farmer_id, user_id,
                            extraction_status, extracted_at)
       VALUES (gen_random_uuid(), true, 'field', $1, $2, $3, $4::varchar,
               CASE WHEN $4::varchar IS NULL THEN NULL ELSE now() END)
       RETURNING survey_id AS id`,
      [
        over.withFarm ? farmId : null,
        over.withFarmer || over.withFarm ? farmerId : null,
        userIds.pollster,
        over.extracted ? 'done' : null,
      ],
    );
    surveyIds.push(id);
    await ds.query(
      `INSERT INTO surveys_instruments (survey_id, instrument_id) VALUES ($1, $2)`,
      [id, instrumentId],
    );
    return id;
  };
  const addResponse = (
    surveyId: string,
    questionId: string,
    v: { num?: number; option?: string; text?: string },
  ) =>
    one(
      `INSERT INTO responses (response_id, survey_id, question_id, numeric_value, option_id, text_value)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5) RETURNING response_id AS id`,
      [surveyId, questionId, v.num ?? null, v.option ?? null, v.text ?? null],
    );
  const addDontKnow = (surveyId: string, questionId: string) =>
    one(
      `INSERT INTO responses (response_id, survey_id, question_id, dont_know)
       VALUES (gen_random_uuid(), $1, $2, true) RETURNING response_id AS id`,
      [surveyId, questionId],
    );

  const stored = (surveyId: string, questionId?: string) =>
    ds.query<StoredResponse[]>(
      `SELECT * FROM responses
        WHERE survey_id = $1 AND ($2::uuid IS NULL OR question_id = $2::uuid)
        ORDER BY created_at, response_id`,
      [surveyId, questionId ?? null],
    );
  const batch = (
    surveyId: string,
    items: Body[],
    as: Auth = auth('pollster'),
  ) =>
    http()
      .post('/api/responses/batch')
      .set(as)
      .send(items.map((item) => ({ surveyId, ...item })));
  const submitPublic = (items: Body[]) =>
    http()
      .post('/api/public/surveys')
      .send({
        instrumentId,
        consent: { consentDocumentId, acceptedDataProcessing: true },
        responses: items,
      });
  const publicSurveyIds = async () =>
    (
      await ds.query<{ survey_id: string }[]>(
        `SELECT s.survey_id FROM surveys s
           JOIN surveys_instruments si ON si.survey_id = s.survey_id
          WHERE si.instrument_id = $1 AND s.origin = 'public'`,
        [instrumentId],
      )
    ).map((r) => r.survey_id);
  /** Envío público que debe rechazarse con `code` sin dejar ninguna encuesta. */
  const expectPublicRejection = async (
    items: Body[],
    code: string,
    questionId: string,
  ) => {
    const before = (await publicSurveyIds()).length;
    const res = await submitPublic(items);
    expect(res.status).toBe(400);
    expect(codeOf(res)).toBe(code);
    expect((res.body as { questionId?: string }).questionId).toBe(questionId);
    expect((await publicSurveyIds()).length).toBe(before);
  };

  const patchQuestion = (
    questionId: string,
    body: Body,
    role: Role = 'researcher',
  ) =>
    http()
      .patch(`/api/sections/${sectionId}/questions/${questionId}`)
      .set(auth(role))
      .send(body);
  const patchOption = (
    questionId: string,
    optionId: string,
    body: Body,
    role: Role = 'researcher',
  ) =>
    http()
      .patch(`/api/questions/${questionId}/options/${optionId}`)
      .set(auth(role))
      .send(body);
  const structureOf = async (id = instrumentId) =>
    (
      (
        await http()
          .get(`/api/instruments/${id}/editor-structure`)
          .set(auth())
          .expect(200)
      ).body as StructureBody
    ).sections.flatMap((s) => s.questions);

  const responses = async (surveyId: string, role: Role = 'researcher') =>
    (
      await http()
        .get(`/api/surveys/${surveyId}/responses`)
        .set(auth(role))
        .expect(200)
    ).body as ResponsesBody;
  const correct = async (surveyId: string, questionId: string, value: Body) =>
    http()
      .patch(`/api/surveys/${surveyId}/responses/${questionId}`)
      .set(auth())
      .send({
        ...value,
        reason: REASON,
        expectedRevision: (await responses(surveyId)).correctionRevision,
      });
  const corrections = async (surveyId: string) =>
    (
      (
        await http()
          .get(`/api/surveys/${surveyId}/corrections`)
          .set(auth())
          .expect(200)
      ).body as { items: CorrectionView[] }
    ).items;
  const farmerAge = async () =>
    (
      await ds.query<{ age: number | null }[]>(
        `SELECT age FROM farmers WHERE id = $1`,
        [farmerId],
      )
    )[0].age;

  beforeAll(async () => {
    // Importar AppModule ya cargó el `.env`; aquí aún no hay conexión.
    const url = process.env.DATABASE_URL;
    if (!url || looksLikeProduction(url)) {
      throw new Error(
        'e2e-122 solo corre contra desarrollo: DATABASE_URL falta o no está declarada en SYNC_DEV_DATABASE_HOSTS.',
      );
    }

    const mod: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(getOptionsToken())
      .useValue([{ ttl: 60_000, limit: 100_000 }])
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    ds = mod.get(DataSource);

    const hash = await bcrypt.hash(PASSWORD, 10);
    for (const role of ['admin', 'researcher', 'pollster'] as const) {
      const email = `${PREFIX}-${role}@test.local`;
      await ds.query(`DELETE FROM users WHERE email = $1`, [email]);
      userIds[role] = await one(
        `INSERT INTO users (user_id, name, last_name, email, password, role_id, must_change_password)
         SELECT gen_random_uuid(), 'E2E', 'Spec122', $1, $2, role_id, false
           FROM roles WHERE name = $3 RETURNING user_id AS id`,
        [email, hash, role],
      );
      const login = await http()
        .post('/api/auth/login')
        .send({ email, password: PASSWORD })
        .expect(200);
      tokens[role] = (login.body as { accessToken: string }).accessToken;
    }

    consentDocumentId = await one(
      `SELECT consent_document_id AS id FROM consent_documents
        WHERE status = 'published' ORDER BY published_at DESC LIMIT 1`,
    );

    const [town] = await ds.query<{ town_id: string; department_id: string }[]>(
      `SELECT town_id, department_id FROM towns ORDER BY department_id, name LIMIT 1`,
    );
    departmentId = town.department_id;
    farmId = await one(
      `INSERT INTO farms (farm_id, name, town_id) VALUES (gen_random_uuid(), $1, $2)
       RETURNING farm_id AS id`,
      [NAME('Finca'), town.town_id],
    );
    farmerId = await one(
      `INSERT INTO farmers (id, name, document_id, age)
       VALUES (gen_random_uuid(), $1, $2, 40) RETURNING id`,
      [NAME('Productor'), `122${RUN}01`],
    );
    await ds.query(
      `INSERT INTO farmer_farms (farmer_id, farm_id, role, is_primary, source)
       VALUES ($1, $2, 'owner', true, 'e2e-122')`,
      [farmerId, farmId],
    );

    instrumentId = await one(
      `INSERT INTO instruments (instrument_id, name, version, publish_date, is_active, is_public, scope_level)
       VALUES (gen_random_uuid(), $1, 1, CURRENT_DATE, true, true, 'farm') RETURNING instrument_id AS id`,
      [NAME('Instrumento')],
    );
    instrumentIds.push(instrumentId);
    sectionId = await one(
      `INSERT INTO sections (section_id, name, "order", instrument_id)
       VALUES (gen_random_uuid(), $1, 1, $2) RETURNING section_id AS id`,
      [NAME('Sección'), instrumentId],
    );

    q.age = await addQuestion('numeric', 'Edad', {
      systemField: 'farmer.age',
      required: true,
    });
    q.ph = await addQuestion('numeric', 'pH');
    q.rend = await addQuestion('numeric_with_unit', 'Rendimiento');
    o.kg = await addOption(q.rend, 'kg/ha/año');
    o.cargas = await addOption(q.rend, 'cargas/ha/año');
    q.plain = await addQuestion('numeric', 'Sin configurar');
    q.text = await addQuestion('open_text', 'Texto');
    q.lat = await addQuestion('numeric', 'Latitud', {
      systemField: 'farm.latitude',
    });
    q.edit = await addQuestion('numeric', 'Editable');
    q.editUnit = await addQuestion('numeric_with_unit', 'Editable con unidad');
    o.edit = await addOption(q.editUnit, 'ha');
    q.dash = await addQuestion('numeric', 'Gráfico');
    q.dashSmall = await addQuestion('numeric', 'Gráfico bajo el umbral');

    try {
      for (const [questionId, r] of [
        [q.age, AGE],
        [q.ph, PH],
        [q.rend, null],
        [q.dash, null],
        [q.dashSmall, null],
      ] as const) {
        await ds.query(
          `UPDATE questions SET numeric_range = $2::jsonb, allow_dont_know = true
            WHERE question_id = $1`,
          [questionId, r ? JSON.stringify(r) : null],
        );
      }
      for (const [optionId, r] of [
        [o.kg, KG],
        [o.cargas, CARGAS],
      ] as const) {
        await ds.query(
          `UPDATE options_question SET numeric_range = $2::jsonb WHERE option_id = $1`,
          [optionId, JSON.stringify(r)],
        );
      }
    } catch (e) {
      console.warn('Montaje e2e-122 sin rangos:', (e as Error).message);
    }
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    if (!app) return;
    const safe = async (sql: string, params: unknown[] = []) => {
      try {
        await ds.query(sql, params);
      } catch (e) {
        console.warn('Limpieza e2e-122:', (e as Error).message);
      }
    };
    if (instrumentIds.length > 0) {
      const all = await ds.query<{ survey_id: string }[]>(
        `SELECT survey_id FROM surveys_instruments WHERE instrument_id = ANY($1::uuid[])`,
        [instrumentIds],
      );
      surveyIds.push(...all.map((r) => r.survey_id));
    }
    await safe(`DELETE FROM selection_criteria WHERE name LIKE $1`, [
      `Spec122 % ${RUN}`,
    ]);
    for (const table of [
      'response_correction_events',
      'entity_field_discrepancies',
      'consent_records',
      'responses',
      'surveys_instruments',
      'surveys',
    ]) {
      await safe(`DELETE FROM ${table} WHERE survey_id = ANY($1::uuid[])`, [
        surveyIds,
      ]);
    }
    await safe(
      `DELETE FROM options_question WHERE question_id IN
         (SELECT q.question_id FROM questions q JOIN sections s ON s.section_id = q.section_id
           WHERE s.instrument_id = ANY($1::uuid[]))`,
      [instrumentIds],
    );
    await safe(
      `DELETE FROM questions WHERE section_id IN
         (SELECT section_id FROM sections WHERE instrument_id = ANY($1::uuid[]))`,
      [instrumentIds],
    );
    await safe(`DELETE FROM sections WHERE instrument_id = ANY($1::uuid[])`, [
      instrumentIds,
    ]);
    await safe(
      `DELETE FROM instruments WHERE instrument_id = ANY($1::uuid[])`,
      [instrumentIds],
    );
    await safe(`DELETE FROM farmer_farms WHERE farmer_id = $1`, [farmerId]);
    await safe(`DELETE FROM farms WHERE farm_id = $1`, [farmId]);
    await safe(`DELETE FROM farmers WHERE id = $1`, [farmerId]);
    await safe(`DELETE FROM data_export_logs WHERE user_email LIKE $1`, [
      `${PREFIX}-%`,
    ]);
    await safe(`DELETE FROM users WHERE email LIKE $1`, [`${PREFIX}-%`]);
    await app.close();
  });

  // ─── Configuración ───────────────────────────────────────────────────────

  describe('C1 — guardar, leer, reemplazar y quitar', () => {
    it.each(['admin', 'researcher'] as const)(
      'C1 — %s configura una pregunta numeric',
      async (role) => {
        await patchQuestion(
          q.edit,
          { numericRange: PH, allowDontKnow: true },
          role,
        ).expect(200);
        let view = (await structureOf()).find((x) => x.questionId === q.edit)!;
        expect(view.numericRange).toEqual(PH);
        expect(view.allowDontKnow).toBe(true);

        // Reemplaza el objeto completo: los límites omitidos quedan en null.
        await patchQuestion(
          q.edit,
          { numericRange: { hardMin: 1 } },
          role,
        ).expect(200);
        view = (await structureOf()).find((x) => x.questionId === q.edit)!;
        expect(view.numericRange).toEqual(range(1, null, null, null));

        await patchQuestion(
          q.edit,
          { numericRange: null, allowDontKnow: false },
          role,
        ).expect(200);
        view = (await structureOf()).find((x) => x.questionId === q.edit)!;
        expect(view.numericRange).toBeNull();
        expect(view.allowDontKnow).toBe(false);
      },
    );

    it('C1 — el rango de una unidad se guarda en su opción', async () => {
      await patchOption(q.editUnit, o.edit, { numericRange: KG }).expect(200);
      const option = async () =>
        (await structureOf())
          .find((x) => x.questionId === q.editUnit)!
          .options.find((x) => x.optionId === o.edit)!;
      expect((await option()).numericRange).toEqual(KG);
      await patchOption(q.editUnit, o.edit, { numericRange: null }).expect(200);
      expect((await option()).numericRange).toBeNull();
    });
  });

  describe('C2 — validación del rango', () => {
    it.each([
      ['hardMin > hardMax', range(10, 5, null, null)],
      ['softMin < hardMin', range(10, 110, 5, 90)],
      ['softMax > hardMax', range(10, 110, 18, 120)],
      ['softMin > softMax', range(null, null, 9, 4)],
    ])('C2 — %s → INVALID_NUMERIC_RANGE', async (_label, numericRange) => {
      const res = await patchQuestion(q.edit, { numericRange });
      expect(res.status).toBe(400);
      expect(codeOf(res)).toBe('INVALID_NUMERIC_RANGE');
    });

    it('C2 — rango no admitido: texto, coordenadas y pregunta con unidad', async () => {
      for (const questionId of [q.text, q.lat, q.editUnit]) {
        const res = await patchQuestion(questionId, { numericRange: PH });
        expect(res.status).toBe(400);
        expect(codeOf(res)).toBe('NUMERIC_RANGE_NOT_SUPPORTED');
      }
    });

    it('C2 — «No sabe» no admitido en texto ni coordenadas', async () => {
      for (const questionId of [q.text, q.lat]) {
        const res = await patchQuestion(questionId, { allowDontKnow: true });
        expect(res.status).toBe(400);
        expect(codeOf(res)).toBe('DONT_KNOW_NOT_SUPPORTED');
      }
    });

    it('C2 — límites inclusivos y opcionales (función pura)', () => {
      const { classifyNumericValue } = numericRangeModule();
      const cases: [number, NumericRange | null, string][] = [
        [1.99, PH, 'impossible'],
        [2, PH, 'unusual'],
        [3.99, PH, 'unusual'],
        [4, PH, 'ok'],
        [8, PH, 'ok'],
        [8.01, PH, 'unusual'],
        [12, PH, 'unusual'],
        [12.01, PH, 'impossible'],
        [0, KG, 'unusual'],
        [-1, KG, 'impossible'],
        [0, range(null, 10, null, null), 'ok'],
        [11, range(null, 10, null, null), 'impossible'],
        [3, range(null, null, 4, null), 'unusual'],
        [1e9, null, 'ok'],
      ];
      for (const [value, r, expected] of cases) {
        expect([value, classifyNumericValue(value, r)]).toEqual([
          value,
          expected,
        ]);
      }
    });

    it('C2 — validar, normalizar y tipos admitidos (funciones puras)', () => {
      const m = numericRangeModule();
      expect(m.validateNumericRange(PH)).toBeNull();
      expect(m.validateNumericRange(range(5, 5, 5, 5))).toBeNull();
      expect(typeof m.validateNumericRange(range(9, 1, null, null))).toBe(
        'string',
      );
      expect(typeof m.validateNumericRange({ hardMin: NaN })).toBe('string');
      expect(m.normalizeNumericRange(range(null, null, null, null))).toBeNull();
      expect(m.normalizeNumericRange({ softMin: 3 })).toEqual(
        range(null, null, 3, null),
      );
      expect(m.supportsNumericQuality('numeric', 'farmer.age')).toBe(true);
      expect(m.supportsNumericQuality('numeric_with_unit', 'farm.area')).toBe(
        true,
      );
      for (const field of [
        'farm.latitude',
        'farm.longitude',
        'farmer.documentId',
        'farmer.phone',
        'farmer.producerPhone',
      ]) {
        expect([field, m.supportsNumericQuality('numeric', field)]).toEqual([
          field,
          false,
        ]);
      }
      expect(m.supportsNumericQuality('open_text', null)).toBe(false);
    });
  });

  it.each([
    ['render', () => `/api/instruments/${instrumentId}/render`, true],
    ['público', () => `/api/public/surveys/${instrumentId}`, false],
    ['editor', () => `/api/instruments/${instrumentId}/editor-structure`, true],
  ] as const)(
    'C3 — la lectura «%s» trae los campos',
    async (_label, path, logged) => {
      const res = await http()
        .get(path())
        .set(logged ? auth() : {})
        .expect(200);
      const all = (res.body as StructureBody).sections.flatMap(
        (s) => s.questions,
      );
      const get = (id: string) => all.find((x) => x.questionId === id)!;
      expect(get(q.ph).numericRange).toEqual(PH);
      expect(get(q.ph).allowDontKnow).toBe(true);
      const rend = get(q.rend);
      expect(rend.numericRange).toBeNull();
      expect(
        rend.options.find((x) => x.optionId === o.cargas)!.numericRange,
      ).toEqual(CARGAS);
      expect(get(q.plain).numericRange).toBeNull();
      expect(get(q.plain).allowDontKnow).toBe(false);
    },
  );

  describe('C4 — copias', () => {
    const expectCopy = (ph: QuestionView, rend: QuestionView) => {
      expect(ph.numericRange).toEqual(PH);
      expect(ph.allowDontKnow).toBe(true);
      expect(rend.allowDontKnow).toBe(true);
      expect(
        rend.options.find((x) => x.text === 'kg/ha/año')!.numericRange,
      ).toEqual(KG);
      expect(
        rend.options.find((x) => x.text === 'cargas/ha/año')!.numericRange,
      ).toEqual(CARGAS);
    };

    it('C4 — duplicar el instrumento conserva rangos y «No sabe»', async () => {
      const res = await http()
        .post(`/api/instruments/${instrumentId}/duplicate`)
        .set(auth('admin'))
        .send({ name: NAME('Copia'), version: 2 })
        .expect(201);
      const copyId = (res.body as { instrumentId: string }).instrumentId;
      instrumentIds.push(copyId);
      const all = await structureOf(copyId);
      expectCopy(
        all.find((x) => x.text === NAME('pH'))!,
        all.find((x) => x.text === NAME('Rendimiento'))!,
      );
    });

    it('C4 — copiar una pregunta los conserva', async () => {
      const targetInstrument = await one(
        `INSERT INTO instruments (instrument_id, name, version, publish_date, is_active)
         VALUES (gen_random_uuid(), $1, 1, CURRENT_DATE, true) RETURNING instrument_id AS id`,
        [NAME('Destino')],
      );
      instrumentIds.push(targetInstrument);
      const target = await one(
        `INSERT INTO sections (section_id, name, "order", instrument_id)
         VALUES (gen_random_uuid(), $1, 1, $2) RETURNING section_id AS id`,
        [NAME('Sección destino'), targetInstrument],
      );
      for (const sourceQuestionId of [q.ph, q.rend]) {
        await http()
          .post(`/api/sections/${target}/questions/copy`)
          .set(auth('admin'))
          .send({ sourceQuestionId })
          .expect(201);
      }
      const all = await structureOf(targetInstrument);
      expectCopy(
        all.find((x) => x.text === NAME('pH'))!,
        all.find((x) => x.text === NAME('Rendimiento'))!,
      );
    });
  });

  describe('C5 — sincronización de instrumentos', () => {
    type Extended = Omit<ManifestQuestion, 'options'> & {
      numericRange?: NumericRange | null;
      allowDontKnow?: boolean;
      options: (ManifestOption & { numericRange?: NumericRange | null })[];
    };
    const questionsOf = (m: InstrumentManifest) =>
      m.instruments[0].sections.flatMap((s) => s.questions) as Extended[];
    /** Aplica el manifiesto editado y devuelve lo que quedaría; siempre revierte. */
    const applyAndRollback = async (edit: (questions: Extended[]) => void) => {
      let result: Extended[] = [];
      await ds
        .transaction(async (manager) => {
          const current = await exportManifest(manager, {
            instrumentIds: [instrumentId],
          });
          const desired = structuredClone(current);
          edit(questionsOf(desired));
          await applyPlan(
            manager,
            buildPlan({ base: current, desired, current }),
          );
          result = questionsOf(
            await exportManifest(manager, { instrumentIds: [instrumentId] }),
          );
          throw new Rollback();
        })
        .catch((e: unknown) => {
          if (!(e instanceof Rollback)) throw e;
        });
      return result;
    };

    it('C5 — exporta los campos y aplica un cambio de rango', async () => {
      const exported = questionsOf(
        await exportManifest(ds, { instrumentIds: [instrumentId] }),
      );
      expect(exported.find((x) => x.questionId === q.ph)).toMatchObject({
        numericRange: PH,
        allowDontKnow: true,
      });
      const after = await applyAndRollback((questions) => {
        questions.find((x) => x.questionId === q.ph)!.numericRange = AGE;
        questions
          .find((x) => x.questionId === q.rend)!
          .options.find((x) => x.optionId === o.kg)!.numericRange = null;
      });
      expect(after.find((x) => x.questionId === q.ph)!.numericRange).toEqual(
        AGE,
      );
      expect(
        after
          .find((x) => x.questionId === q.rend)!
          .options.find((x) => x.optionId === o.kg)!.numericRange,
      ).toBeNull();
    });

    it('C5 — un manifiesto anterior, sin las claves, conserva el destino', async () => {
      const after = await applyAndRollback((questions) => {
        for (const question of questions) {
          delete question.numericRange;
          delete question.allowDontKnow;
          for (const option of question.options) delete option.numericRange;
        }
        // Un cambio real fuerza la escritura de la pregunta y de la opción.
        const ph = questions.find((x) => x.questionId === q.ph)!;
        ph.text = `${ph.text} editada`;
        const kg = questions
          .find((x) => x.questionId === q.rend)!
          .options.find((x) => x.optionId === o.kg)!;
        kg.text = `${kg.text} editada`;
      });
      const ph = after.find((x) => x.questionId === q.ph)!;
      expect(ph.text).toContain('editada');
      expect(ph.numericRange).toEqual(PH);
      expect(ph.allowDontKnow).toBe(true);
      expect(
        after
          .find((x) => x.questionId === q.rend)!
          .options.find((x) => x.optionId === o.kg)!.numericRange,
      ).toEqual(KG);
    });

    it('C5 — los valores vacíos se exportan pero no cambian el hash', async () => {
      const exported = questionsOf(
        await exportManifest(ds, { instrumentIds: [instrumentId] }),
      );
      const plain = exported.find((x) => x.questionId === q.plain)!;
      expect(plain).toMatchObject({ numericRange: null, allowDontKnow: false });
      expect(plain.hash).toBe(
        contentHash({
          ...plain,
          hash: undefined,
          options: undefined,
          numericRange: undefined,
          allowDontKnow: undefined,
        }),
      );
    });
  });

  // ─── Campo: batch e individual ───────────────────────────────────────────

  it('C6 — el batch guarda y marca lo imposible y lo inusual, sin rechazar', async () => {
    const survey = await addSurvey();
    await batch(survey, [
      { questionId: q.ph, numericValue: 0 },
      { questionId: q.rend, numericValue: 800, optionId: o.cargas },
      { questionId: q.plain, numericValue: 1e6 },
      { questionId: q.text, textValue: 'resto de la encuesta' },
    ]).expect(201);
    expect(await stored(survey)).toHaveLength(4);
    expect((await stored(survey, q.ph))[0].range_flag).toBe('impossible');
    expect((await stored(survey, q.rend))[0].range_flag).toBe('impossible');
    expect((await stored(survey, q.plain))[0].range_flag).toBeNull();
  });

  it('C6 — el individual también guarda y marca, con el rango de la unidad', async () => {
    const survey = await addSurvey();
    await http()
      .post('/api/responses')
      .set(auth('pollster'))
      .send({
        surveyId: survey,
        questionId: q.rend,
        numericValue: 20,
        optionId: o.kg,
      })
      .expect(201);
    expect((await stored(survey, q.rend))[0].range_flag).toBe('unusual');
    // El mismo número en cargas/ha es habitual.
    const other = await addSurvey();
    await batch(other, [
      { questionId: q.rend, numericValue: 20, optionId: o.cargas },
    ]).expect(201);
    expect((await stored(other, q.rend))[0].range_flag).toBeNull();
  });

  it('C7 — guarda si un valor inusual se confirmó o no', async () => {
    const confirmed = await addSurvey();
    await batch(confirmed, [
      { questionId: q.ph, numericValue: 9, rangeConfirmed: true },
    ]).expect(201);
    expect((await stored(confirmed, q.ph))[0]).toMatchObject({
      range_flag: 'unusual',
      range_confirmed: true,
    });
    const unconfirmed = await addSurvey();
    await batch(unconfirmed, [{ questionId: q.ph, numericValue: 9 }]).expect(
      201,
    );
    expect((await stored(unconfirmed, q.ph))[0]).toMatchObject({
      range_flag: 'unusual',
      range_confirmed: false,
    });
  });

  it('C7 — lo imposible sigue marcado aunque llegue confirmado', async () => {
    const survey = await addSurvey();
    await batch(survey, [
      { questionId: q.ph, numericValue: 0, rangeConfirmed: true },
    ]).expect(201);
    expect((await stored(survey, q.ph))[0].range_flag).toBe('impossible');
  });

  it('C8 — un cliente viejo, sin campos nuevos, guarda igual que hoy', async () => {
    const survey = await addSurvey();
    await batch(survey, [
      { questionId: q.ph, numericValue: 6.5 },
      { questionId: q.rend, numericValue: 1500, optionId: o.kg },
    ]).expect(201);
    expect((await stored(survey, q.ph))[0]).toMatchObject({
      numeric_value: 6.5,
      dont_know: false,
      range_flag: null,
      range_confirmed: false,
    });
    expect((await stored(survey, q.rend))[0]).toMatchObject({
      numeric_value: 1500,
      option_id: o.kg,
      dont_know: false,
    });
  });

  describe('C9 — «No sabe» en campo', () => {
    const EMPTY = {
      numeric_value: null,
      option_id: null,
      text_value: null,
      boolean_value: null,
      dont_know: true,
      range_flag: null,
    };

    it('C9 — crea una fila sin valores, también con unidad', async () => {
      const survey = await addSurvey();
      await batch(survey, [
        { questionId: q.ph, dontKnow: true },
        { questionId: q.rend, dontKnow: true },
      ]).expect(201);
      expect((await stored(survey, q.ph))[0]).toMatchObject(EMPTY);
      expect((await stored(survey, q.rend))[0]).toMatchObject(EMPTY);
    });

    it('C9 — con solo la unidad, la unidad se descarta', async () => {
      const survey = await addSurvey();
      await batch(survey, [
        { questionId: q.rend, dontKnow: true, optionId: o.kg },
      ]).expect(201);
      expect((await stored(survey, q.rend))[0]).toMatchObject(EMPTY);
    });

    it('C9 — con un número contradictorio gana el número, y el log no lleva el valor', async () => {
      const warned: string[] = [];
      jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation((message: unknown) => {
          warned.push(String(message));
        });
      const survey = await addSurvey();
      await batch(survey, [
        { questionId: q.ph, dontKnow: true, numericValue: 7.0625 },
      ]).expect(201);
      expect((await stored(survey, q.ph))[0]).toMatchObject({
        numeric_value: 7.0625,
        dont_know: false,
      });
      const lines = warned.filter((line) => line.includes('[spec122]'));
      expect(lines.some((line) => line.includes(survey))).toBe(true);
      expect(lines.some((line) => line.includes(q.ph))).toBe(true);
      expect(lines.join('\n')).not.toContain('7.0625');
    });

    it('C9 — se guarda aunque la pregunta no lo permita', async () => {
      const survey = await addSurvey();
      await batch(survey, [{ questionId: q.plain, dontKnow: true }]).expect(
        201,
      );
      expect((await stored(survey, q.plain))[0].dont_know).toBe(true);
    });
  });

  it('C10 — el par incompleto conserva el 400 y el mensaje que reconoce el móvil', async () => {
    const survey = await addSurvey();
    const res = await batch(survey, [{ questionId: q.rend, numericValue: 5 }]);
    expect(res.status).toBe(400);
    expect((res.body as { message: string }).message).toMatch(
      /numeric_with_unit.*(require|both)/i,
    );
    expect(await stored(survey)).toHaveLength(0);
  });

  it('C10 — reenviar el lote no duplica ni cambia las marcas', async () => {
    const survey = await addSurvey();
    await batch(survey, [
      { questionId: q.ph, numericValue: 9, rangeConfirmed: true },
      { questionId: q.rend, dontKnow: true },
    ]).expect(201);
    const before = await stored(survey);
    await batch(survey, [{ questionId: q.ph, numericValue: 9 }]).expect(201);
    expect(await stored(survey)).toEqual(before);
    expect(before).toHaveLength(2);
  });

  // ─── Canal público ───────────────────────────────────────────────────────

  describe('C11 — número y unidad completos', () => {
    it.each([
      ['solo la unidad', () => ({ optionId: o.kg })],
      ['solo el número', () => ({ numericValue: 1500 })],
    ] as const)(
      'C11 — %s → 400, aunque sea opcional',
      async (_label, value) => {
        await expectPublicRejection(
          [
            { questionId: q.text, textValue: 'ok' },
            { questionId: q.rend, ...value() },
          ],
          'INCOMPLETE_NUMERIC_WITH_UNIT',
          q.rend,
        );
      },
    );

    it('C11 — vacía o completa, se acepta', async () => {
      await submitPublic([{ questionId: q.text, textValue: 'ok' }]).expect(201);
      const res = await submitPublic([
        { questionId: q.rend, numericValue: 1500, optionId: o.kg },
      ]).expect(201);
      const { surveyId } = res.body as { surveyId: string };
      expect((await stored(surveyId, q.rend))[0].numeric_value).toBe(1500);
    });
  });

  describe('C12 — rango y «No sabe» en el canal público', () => {
    it('C12 — imposible → VALUE_OUT_OF_RANGE, sin crear nada', async () => {
      await expectPublicRejection(
        [
          { questionId: q.text, textValue: 'ok' },
          { questionId: q.ph, numericValue: 0, rangeConfirmed: true },
        ],
        'VALUE_OUT_OF_RANGE',
        q.ph,
      );
    });

    it('C12 — «No sabe» no permitido → DONT_KNOW_NOT_ALLOWED', async () => {
      await expectPublicRejection(
        [{ questionId: q.plain, dontKnow: true }],
        'DONT_KNOW_NOT_ALLOWED',
        q.plain,
      );
    });

    it('C12 — «No sabe» con un número → INVALID_DONT_KNOW', async () => {
      await expectPublicRejection(
        [{ questionId: q.ph, dontKnow: true, numericValue: 6 }],
        'INVALID_DONT_KNOW',
        q.ph,
      );
    });

    it('C12 — inusual sin confirmar se guarda marcado, y «No sabe» permitido se guarda', async () => {
      const res = await submitPublic([
        { questionId: q.ph, numericValue: 9 },
        { questionId: q.rend, dontKnow: true },
      ]);
      expect(res.status).toBe(201);
      const { surveyId } = res.body as { surveyId: string };
      expect((await stored(surveyId, q.ph))[0]).toMatchObject({
        range_flag: 'unusual',
        range_confirmed: false,
      });
      expect((await stored(surveyId, q.rend))[0].dont_know).toBe(true);
    });
  });

  // ─── Corrección y lectura ────────────────────────────────────────────────

  describe('C13 — corrección', () => {
    let survey: string;
    beforeAll(async () => {
      survey = await addSurvey();
      await addResponse(survey, q.ph, { num: 0 });
      await addResponse(survey, q.plain, { num: 3 });
      await addResponse(survey, q.rend, { num: 800, option: o.cargas });
    });

    it.each([
      [
        'imposible',
        () => q.ph,
        { numericValue: 0, rangeConfirmed: true },
        'VALUE_OUT_OF_RANGE',
      ],
      [
        'inusual sin confirmar',
        () => q.ph,
        { numericValue: 9 },
        'UNUSUAL_VALUE_NOT_CONFIRMED',
      ],
      [
        '«No sabe» no permitido',
        () => q.plain,
        { dontKnow: true },
        'DONT_KNOW_NOT_ALLOWED',
      ],
      [
        '«No sabe» con un número',
        () => q.ph,
        { dontKnow: true, numericValue: 6 },
        'INVALID_CORRECTION_VALUE',
      ],
    ] as const)(
      'C13 — %s → 400, sin evento',
      async (_label, question, value, code) => {
        const before = (await corrections(survey)).length;
        const res = await correct(survey, question(), value);
        expect(res.status).toBe(400);
        expect(codeOf(res)).toBe(code);
        expect(await corrections(survey)).toHaveLength(before);
      },
    );

    it('C13 — de 0 a «No sabe»: el historial distingue ambos', async () => {
      expect((await correct(survey, q.ph, { dontKnow: true })).status).toBe(
        200,
      );
      expect((await stored(survey, q.ph))[0]).toMatchObject({
        numeric_value: null,
        dont_know: true,
        range_flag: null,
      });
      const [event] = await corrections(survey);
      expect(event.before!.numericValue).toBe(0);
      expect(event.before!.dontKnow).toBeFalsy();
      expect(event.after).toMatchObject({ numericValue: null, dontKnow: true });
    });

    it('C13 — con unidad: «No sabe» la limpia y un inusual confirmado recalcula la marca', async () => {
      expect((await correct(survey, q.rend, { dontKnow: true })).status).toBe(
        200,
      );
      expect((await stored(survey, q.rend))[0]).toMatchObject({
        option_id: null,
        dont_know: true,
      });
      const res = await correct(survey, q.rend, {
        numericValue: 20,
        optionId: o.kg,
        rangeConfirmed: true,
      });
      expect(res.status).toBe(200);
      expect((await stored(survey, q.rend))[0]).toMatchObject({
        numeric_value: 20,
        dont_know: false,
        range_flag: 'unusual',
        range_confirmed: true,
      });
    });
  });

  it('C14 — GET /responses: marcas para ADMIN y RESEARCHER, solo `dontKnow` para el POLLSTER', async () => {
    const survey = await addSurvey();
    await batch(survey, [
      { questionId: q.ph, numericValue: 9, rangeConfirmed: true },
      { questionId: q.rend, dontKnow: true },
    ]).expect(201);
    for (const role of ['admin', 'researcher'] as const) {
      const rows = (await responses(survey, role)).responses;
      expect(rows.find((r) => r.questionId === q.ph)).toMatchObject({
        dontKnow: false,
        rangeFlag: 'unusual',
        rangeConfirmed: true,
      });
      expect(rows.find((r) => r.questionId === q.rend)).toMatchObject({
        dontKnow: true,
        rangeFlag: null,
      });
    }
    const own = (await responses(survey, 'pollster')).responses;
    expect(own.find((r) => r.questionId === q.rend)!.dontKnow).toBe(true);
    for (const row of own) {
      expect(row).not.toHaveProperty('rangeFlag');
      expect(row).not.toHaveProperty('rangeConfirmed');
    }
  });

  // ─── Consumidores ────────────────────────────────────────────────────────

  describe('C15 — ficha', () => {
    const openDiscrepancies = async (survey: string) =>
      (
        await ds.query<unknown[]>(
          `SELECT 1 FROM entity_field_discrepancies WHERE survey_id = $1 AND status = 'open'`,
          [survey],
        )
      ).length;

    it('C15 — una edad «No sabe» no pisa la ficha ni crea discrepancia', async () => {
      const survey = await addSurvey({ withFarmer: true });
      await batch(survey, [{ questionId: q.age, dontKnow: true }]).expect(201);
      expect((await stored(survey, q.age))[0].dont_know).toBe(true);
      expect(await farmerAge()).toBe(40);
      expect(await openDiscrepancies(survey)).toBe(0);
    });

    it('C15 — corregir a «No sabe» no toca la ficha y cierra la discrepancia abierta', async () => {
      const survey = await addSurvey({ withFarmer: true, extracted: true });
      await addResponse(survey, q.age, { num: 45 });
      await ds.query(
        `INSERT INTO entity_field_discrepancies
           (entity_type, farmer_id, field, system_field, current_value, submitted_value, survey_id)
         VALUES ('farmer', $1, 'age', 'farmer.age', '40'::jsonb, '45'::jsonb, $2)`,
        [farmerId, survey],
      );
      const res = await correct(survey, q.age, { dontKnow: true });
      expect(res.status).toBe(200);
      expect(
        (res.body as { discrepanciesCreated: number }).discrepanciesCreated,
      ).toBe(0);
      expect(await farmerAge()).toBe(40);
      expect(await openDiscrepancies(survey)).toBe(0);
    });
  });

  describe('C16 y C18 — criterios y Excel de la finca', () => {
    beforeAll(async () => {
      const survey = await addSurvey({ withFarm: true, extracted: true });
      await addResponse(survey, q.text, { text: NAME('respuesta') });
      await addResponse(survey, q.plain, { num: 3 });
      try {
        await addDontKnow(survey, q.rend);
        await addDontKnow(survey, q.ph);
        await ds.query(
          `INSERT INTO responses (response_id, survey_id, question_id, numeric_value, range_flag, range_confirmed)
           VALUES (gen_random_uuid(), $1, $2, 95, 'unusual', true)`,
          [survey, q.age],
        );
      } catch (e) {
        console.warn('Montaje e2e-122 sin «No sabe»:', (e as Error).message);
      }
    });

    it.each([
      ['between', { operator: 'between', value: 4, valueTo: 8 }],
      ['answered', { operator: 'answered' }],
    ])(
      'C16 — «No sabe» con el operador %s da sin_informacion',
      async (label, condition) => {
        // La fila existe: si no, «sin información» saldría por falta de respuesta.
        const rows = await ds.query<{ dont_know?: boolean }[]>(
          `SELECT r.* FROM responses r JOIN surveys s ON s.survey_id = r.survey_id
            WHERE s.farm_id = $1 AND r.question_id = $2`,
          [farmId, q.ph],
        );
        expect(rows.map((r) => r.dont_know)).toEqual([true]);

        const created = await http()
          .post('/api/selection-criteria')
          .set(auth('admin'))
          .send({
            name: NAME(`Criterio ${label}`),
            description: 'Criterio de prueba del spec 122',
            phase: 'preselection',
            kind: 'inclusion',
            weight: 'mandatory',
            combination: 'all',
            departmentIds: [departmentId],
            cropIds: [],
            conditions: [
              { questionIds: [q.ph], quantifier: 'any', ...condition },
            ],
          })
          .expect(201);
        const { criterionId } = created.body as { criterionId: string };
        const matrix = await http()
          .get('/api/selection-criteria/matrix')
          .set(auth())
          .expect(200);
        const row = (
          matrix.body as {
            rows: {
              farmId: string;
              results: Record<string, { auto: string }>;
            }[];
          }
        ).rows.find((r) => r.farmId === farmId)!;
        expect(row.results[criterionId].auto).toBe('sin_informacion');
      },
    );

    it('C18 — el Excel muestra «No sabe» y la columna final de valores fuera de rango', async () => {
      const res = await http()
        .post('/api/production-units/export')
        .set(auth())
        .send({ farmIds: [farmId], filters: { departmentId: null } })
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => callback(null, Buffer.concat(chunks)));
        })
        .expect(201);
      const workbook = newWorkbook();
      await workbook.xlsx.load(res.body as ArrayBuffer);
      const grids = workbook.worksheets.map((sheet) => {
        const grid: string[][] = [];
        sheet.eachRow((row) => {
          const cells: string[] = [];
          row.eachCell((cell, col) => {
            cells[col - 1] = cell.text;
          });
          grid.push(cells);
        });
        return grid;
      });
      const [header, ...rows] = grids.find((g) => g[0]?.includes(NAME('pH')))!;
      const cell = (title: string) => rows[0][header.indexOf(title)] ?? '';
      expect(header.slice(-2)).toEqual([
        'Respuestas corregidas',
        'Valores fuera de rango',
      ]);
      expect(cell(NAME('pH'))).toBe('No sabe');
      expect(cell(NAME('Rendimiento'))).toBe('No sabe');
      expect(cell(`${NAME('Rendimiento')} (unidad)`)).toBe('');
      expect(cell('Valores fuera de rango')).toContain(NAME('Edad'));
      expect(cell('Valores fuera de rango')).toMatch(/inusual/i);
      expect(cell('Valores fuera de rango')).toMatch(/confirmad/i);
    });
  });

  it('C17 — «No sabe» no cambia el gráfico ni ayuda a pasar el umbral de privacidad', async () => {
    interface ChartQuestion {
      questionId: string;
      suppressed: boolean;
      answeredCount: number | null;
      aggregation: unknown;
    }
    const chart = async (questionId: string) => {
      const res = await http()
        .get('/api/dashboard/analytics')
        .query({ instrumentId })
        .set(auth('admin'))
        .expect(200);
      return (res.body as { questions: ChartQuestion[] }).questions.find(
        (x) => x.questionId === questionId,
      );
    };
    for (const num of [5, 5.5, 6, 6.5, 7, 7.5]) {
      await addResponse(await addSurvey(), q.dash, { num });
    }
    for (const num of [5, 6, 7, 8]) {
      await addResponse(await addSurvey(), q.dashSmall, { num });
    }
    const before = await chart(q.dash);
    expect(before!.answeredCount).toBe(6);
    const smallBefore = await chart(q.dashSmall);

    for (let i = 0; i < 3; i++) {
      const survey = await addSurvey();
      await addDontKnow(survey, q.dash);
      await addDontKnow(survey, q.dashSmall);
    }
    expect(await chart(q.dash)).toEqual(before);
    expect(await chart(q.dashSmall)).toEqual(smallBefore);
    expect((await chart(q.dashSmall))?.aggregation ?? null).toBeNull();
  });
});
