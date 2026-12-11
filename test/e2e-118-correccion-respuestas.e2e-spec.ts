/**
 * Spec 118 — corrección de respuestas de encuestas ya sincronizadas.
 * `spec/118_correccion_respuestas_tras_sincronizar.md`. NACEN EN ROJO. Criterios C01–C14
 * (C15–C17 viven en frontend, MCP y móvil).
 *
 * ENTORNO: SOLO desarrollo (Neon `sosagro-dev`), NUNCA producción. Correr con
 * `--runInBand`. Todo lleva el prefijo `Spec118 … ${RUN}` / `e2e-118` y se
 * elimina en `afterAll` por SQL.
 *
 * Montaje: como en el e2e-113, las encuestas y sus respuestas «ya sincronizadas»
 * se crean por SQL (no hay endpoint para una encuesta de finca con productor
 * extraído); el batch solo se usa en C06, que prueba justamente su interacción
 * con la corrección. Si la implementación necesita ajustar el montaje (p. ej.
 * columnas nuevas), se ajusta sin cambiar lo que afirma cada criterio.
 */

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getOptionsToken } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { AppModule } from '../src/app.module';

jest.setTimeout(240_000);

const PASSWORD = 'E2eTest1234!';
const PREFIX = 'e2e-118';
const RUN = Date.now().toString().slice(-6);
const NAME = (s: string) => `Spec118 ${s} ${RUN}`;
const UNKNOWN = '00000000-0000-4000-8000-000000000118';
const REASON = 'Error de digitación confirmado con el productor';

type Body = Record<string, unknown>;
type Auth = Record<string, string>;

interface ResponseRow {
  responseId: string;
  questionId: string;
  textValue: string | null;
  numericValue: number | null;
  booleanValue: boolean | null;
  optionText: string | null;
  isOther?: boolean;
  corrected?: boolean;
  correctable?: boolean;
}
interface ResponsesBody {
  surveyId: string;
  syncedAt: string;
  correctionRevision?: number;
  responses: ResponseRow[];
}
interface Value {
  optionIds: string[] | null;
  optionTexts: string[] | null;
  textValue: string | null;
  numericValue: number | null;
  booleanValue: boolean | null;
}
interface CorrectionEvent {
  correctionId: string;
  revision: number;
  questionId: string;
  questionText: string;
  isSensitive: boolean;
  before: Value | null;
  after: Value | null;
  reason: string;
  userName?: string;
  createdAt: string;
  valuesRedacted?: boolean;
}
interface CorrectionsBody {
  surveyId: string;
  correctionRevision: number;
  items: CorrectionEvent[];
}
interface CorrectResult {
  correctionRevision: number;
  correction: CorrectionEvent;
  discrepanciesCreated: number;
}
interface MatrixBody {
  rows: { farmId: string; results: Record<string, { auto: string }> }[];
}

/** Carga de `exceljs` en runtime, igual que el e2e-098. */
interface CellLike {
  text: string;
}
interface RowLike {
  eachCell(cb: (cell: CellLike, colNumber: number) => void): void;
}
interface SheetLike {
  eachRow(cb: (row: RowLike) => void): void;
}
interface WorkbookLike {
  xlsx: { load(data: ArrayBuffer): Promise<unknown> };
  worksheets: SheetLike[];
}
function newWorkbook(): WorkbookLike {
  const moduleName = 'exceljs';
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const excel = require(moduleName) as { Workbook: new () => WorkbookLike };
  return new excel.Workbook();
}

describe('Spec 118 — corrección de respuestas tras sincronizar (e2e)', () => {
  let app: INestApplication<App>;
  let ds: DataSource;
  const tokens: Record<string, string> = {};
  const userIds: Record<string, string> = {};
  let writeKey: Auth;
  let readKey: Auth;

  let departmentId: string;
  let farmId: string;
  let farmerId: string;
  let instrumentId: string;
  let otherInstrumentId: string;
  const sectionIds: string[] = [];
  const surveyIds: string[] = [];
  let criterionId: string;

  // Preguntas del instrumento principal.
  const q: Record<string, string> = {};
  // Opciones, por clave legible.
  const o: Record<string, string> = {};
  // Encuestas.
  let sMain: string;
  let sEmpty: string;
  let sPublic: string;
  let sConc: string;
  let sQ9: string;
  let sStale: string;
  let ageResponseId: string;

  const http = () => request(app.getHttpServer());
  const auth = (role = 'researcher'): Auth => ({
    Authorization: `Bearer ${tokens[role]}`,
  });
  const one = async (sql: string, params: unknown[] = []): Promise<string> =>
    (await ds.query<{ id: string }[]>(sql, params))[0].id;

  const addQuestion = (
    sectionId: string,
    type: string,
    text: string,
    extra: {
      systemField?: string;
      sensitive?: boolean;
      archived?: boolean;
    } = {},
  ) =>
    one(
      `INSERT INTO questions (question_id, section_id, text, type_id, is_required, "order",
                              system_field, is_sensitive, archived_at)
       SELECT gen_random_uuid(), $1, $2, type_id, false, 1, $3, $4,
              CASE WHEN $5 THEN now() ELSE NULL END
         FROM types_of_questions WHERE name = $6 RETURNING question_id AS id`,
      [
        sectionId,
        NAME(text),
        extra.systemField ?? null,
        extra.sensitive ?? false,
        extra.archived ?? false,
        type,
      ],
    );
  const addOption = (
    questionId: string,
    text: string,
    extra: { isOther?: boolean; archived?: boolean } = {},
  ) =>
    one(
      `INSERT INTO options_question (option_id, text, value, is_other, archived_at, question_id)
       VALUES (gen_random_uuid(), $1, NULL, $2, CASE WHEN $3 THEN now() ELSE NULL END, $4)
       RETURNING option_id AS id`,
      [text, extra.isOther ?? false, extra.archived ?? false, questionId],
    );
  const addSurvey = async (
    over: {
      origin?: string;
      instrument?: string;
      withFarm?: boolean;
      extracted?: boolean;
    } = {},
  ) => {
    const id = await one(
      `INSERT INTO surveys (survey_id, sincronized, origin, farm_id, farmer_id, user_id,
                            extraction_status, extracted_at)
       VALUES (gen_random_uuid(), true, $1, $2, $3, $4, $5::varchar,
               CASE WHEN $5::varchar IS NULL THEN NULL ELSE now() END)
       RETURNING survey_id AS id`,
      [
        over.origin ?? 'field',
        over.withFarm === false ? null : farmId,
        farmerId,
        userIds.pollster,
        over.extracted ? 'done' : null,
      ],
    );
    await ds.query(
      `INSERT INTO surveys_instruments (survey_id, instrument_id) VALUES ($1, $2)`,
      [id, over.instrument ?? instrumentId],
    );
    surveyIds.push(id);
    return id;
  };
  const addResponse = (
    surveyId: string,
    questionId: string,
    v: {
      text?: string;
      num?: number;
      bool?: boolean;
      option?: string;
    },
  ) =>
    one(
      `INSERT INTO responses (response_id, survey_id, question_id, text_value, numeric_value,
                              boolean_value, option_id)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6) RETURNING response_id AS id`,
      [
        surveyId,
        questionId,
        v.text ?? null,
        v.num ?? null,
        v.bool ?? null,
        v.option ?? null,
      ],
    );

  const responses = async (surveyId: string, as: Auth = auth()) =>
    (await http().get(`/api/surveys/${surveyId}/responses`).set(as).expect(200))
      .body as ResponsesBody;
  const rowsOf = (body: ResponsesBody, questionId: string) =>
    body.responses.filter((r) => r.questionId === questionId);
  const revision = async (surveyId: string) =>
    (await responses(surveyId, auth('admin'))).correctionRevision ?? 0;
  const patch = (
    surveyId: string,
    questionId: string,
    body: Body,
    as: Auth = auth(),
  ) =>
    http()
      .patch(`/api/surveys/${surveyId}/responses/${questionId}`)
      .set(as)
      .send(body);
  /** Corrige con la revisión vigente y espera 200. */
  const correct = async (
    surveyId: string,
    questionId: string,
    value: Body,
    as: Auth = auth(),
  ) =>
    (
      await patch(
        surveyId,
        questionId,
        {
          ...value,
          reason: REASON,
          expectedRevision: await revision(surveyId),
        },
        as,
      ).expect(200)
    ).body as CorrectResult;
  const corrections = async (surveyId: string, as: Auth = auth()) =>
    (
      await http()
        .get(`/api/surveys/${surveyId}/corrections`)
        .set(as)
        .expect(200)
    ).body as CorrectionsBody;
  const codeOf = (res: request.Response) =>
    (res.body as { code?: string }).code;
  const matrixAuto = async () => {
    const res = await http()
      .get('/api/selection-criteria/matrix')
      .set(auth())
      .expect(200);
    const row = (res.body as MatrixBody).rows.find((r) => r.farmId === farmId);
    expect(row).toBeDefined();
    return row!.results[criterionId]?.auto;
  };

  beforeAll(async () => {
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
    for (const role of ['admin', 'researcher', 'pollster']) {
      const email = `${PREFIX}-${role}@test.local`;
      await ds.query(`DELETE FROM users WHERE email = $1`, [email]);
      userIds[role] = await one(
        `INSERT INTO users (user_id, name, last_name, email, password, role_id, must_change_password)
         SELECT gen_random_uuid(), 'E2E', 'Spec118', $1, $2, role_id, false
           FROM roles WHERE name = $3 RETURNING user_id AS id`,
        [email, hash, role],
      );
      const login = await http()
        .post('/api/auth/login')
        .send({ email, password: PASSWORD })
        .expect(200);
      tokens[role] = (login.body as { accessToken: string }).accessToken;
    }
    const key = async (scopes: string[]): Promise<Auth> => {
      const res = await http()
        .post('/api/api-keys')
        .set(auth('admin'))
        .send({
          name: `${PREFIX} ${scopes.join('-')} ${RUN}`,
          scopes,
          userId: userIds.admin,
        })
        .expect(201);
      return { 'X-API-Key': (res.body as { key: string }).key };
    };
    writeKey = await key(['read', 'write']);
    readKey = await key(['read']);

    // Finca y productor (ya extraído: edad 40 en la ficha).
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
      [NAME('Productor'), `118${RUN}01`],
    );
    await ds.query(
      `INSERT INTO farmer_farms (farmer_id, farm_id, role, is_primary, source)
       VALUES ($1, $2, 'owner', true, 'e2e-118')`,
      [farmerId, farmId],
    );

    // Instrumento principal (nivel finca) con una pregunta por caso.
    instrumentId = await one(
      `INSERT INTO instruments (instrument_id, name, version, publish_date, is_active, scope_level)
       VALUES (gen_random_uuid(), $1, 1, CURRENT_DATE, true, 'farm') RETURNING instrument_id AS id`,
      [NAME('Instrumento')],
    );
    const sectionId = await one(
      `INSERT INTO sections (section_id, name, "order", instrument_id)
       VALUES (gen_random_uuid(), $1, 1, $2) RETURNING section_id AS id`,
      [NAME('Sección'), instrumentId],
    );
    sectionIds.push(sectionId);
    q.text = await addQuestion(sectionId, 'open_text', 'Texto');
    q.num = await addQuestion(sectionId, 'numeric', 'Número');
    q.yes = await addQuestion(sectionId, 'yes_no', 'Sí/No');
    q.single = await addQuestion(sectionId, 'single_choice', 'Única');
    q.multi = await addQuestion(sectionId, 'multiple_choice', 'Múltiple');
    q.unit = await addQuestion(sectionId, 'numeric_with_unit', 'Área');
    q.likert = await addQuestion(sectionId, 'likert', 'Likert');
    q.compliance = await addQuestion(sectionId, 'compliance', 'Cumplimiento');
    q.other = await addQuestion(sectionId, 'single_choice', 'Con otros');
    q.image = await addQuestion(sectionId, 'image', 'Foto');
    q.identity = await addQuestion(sectionId, 'open_text', 'Nombre', {
      systemField: 'farmer.name',
    });
    q.archived = await addQuestion(sectionId, 'open_text', 'Archivada', {
      archived: true,
    });
    q.sensitive = await addQuestion(sectionId, 'open_text', 'Sensible', {
      sensitive: true,
    });
    q.crit = await addQuestion(sectionId, 'yes_no', 'Tiene agua');
    q.age = await addQuestion(sectionId, 'numeric', 'Edad', {
      systemField: 'farmer.age',
    });
    q.phone = await addQuestion(sectionId, 'open_text', 'Teléfono', {
      systemField: 'farmer.phone',
    });
    q.resp = await addQuestion(sectionId, 'yes_no', 'Es el productor', {
      systemField: 'farmer.isRespondent',
    });

    o.s1 = await addOption(q.single, 'S1');
    o.s2 = await addOption(q.single, 'S2');
    o.s3 = await addOption(q.single, 'S3 archivada', { archived: true });
    o.m1 = await addOption(q.multi, 'M1');
    o.m2 = await addOption(q.multi, 'M2');
    o.m3 = await addOption(q.multi, 'M3');
    o.ha = await addOption(q.unit, 'ha');
    o.m2u = await addOption(q.unit, 'm2');
    o.l1 = await addOption(q.likert, 'L1');
    o.l3 = await addOption(q.likert, 'L3');
    o.c1 = await addOption(q.compliance, 'C1');
    o.c2 = await addOption(q.compliance, 'C2');
    o.o1 = await addOption(q.other, 'Café');
    o.oOther = await addOption(q.other, 'Otro', { isOther: true });

    // Otro instrumento, para «pregunta ajena».
    otherInstrumentId = await one(
      `INSERT INTO instruments (instrument_id, name, version, publish_date, is_active, scope_level)
       VALUES (gen_random_uuid(), $1, 1, CURRENT_DATE, true, 'farm') RETURNING instrument_id AS id`,
      [NAME('Otro instrumento')],
    );
    const otherSection = await one(
      `INSERT INTO sections (section_id, name, "order", instrument_id)
       VALUES (gen_random_uuid(), $1, 1, $2) RETURNING section_id AS id`,
      [NAME('Otra sección'), otherInstrumentId],
    );
    sectionIds.push(otherSection);
    q.foreign = await addQuestion(otherSection, 'open_text', 'Ajena');

    // Encuesta principal, sincronizada y extraída.
    sMain = await addSurvey({ extracted: true });
    await addResponse(sMain, q.text, { text: 'texto original' });
    await addResponse(sMain, q.num, { num: 10 });
    await addResponse(sMain, q.yes, { bool: false });
    await addResponse(sMain, q.single, { option: o.s1 });
    await addResponse(sMain, q.multi, { option: o.m1 });
    await addResponse(sMain, q.multi, { option: o.m2 });
    await addResponse(sMain, q.unit, { num: 5, option: o.ha });
    await addResponse(sMain, q.likert, { option: o.l1 });
    await addResponse(sMain, q.compliance, { option: o.c1 });
    await addResponse(sMain, q.other, { option: o.o1 });
    await addResponse(sMain, q.identity, { text: NAME('Productor') });
    await addResponse(sMain, q.archived, { text: 'archivada' });
    await addResponse(sMain, q.sensitive, { text: 'sensible original' });
    await addResponse(sMain, q.crit, { bool: false });
    ageResponseId = await addResponse(sMain, q.age, { num: 40 });

    // Encuesta con Q9 = false (el respondiente no es el productor), para C10.
    sQ9 = await addSurvey({ extracted: true });
    await addResponse(sQ9, q.resp, { bool: false });
    await addResponse(sQ9, q.text, { text: 'respondiente aparte' });
    await addResponse(sQ9, q.age, { num: 40 });
    await addResponse(sQ9, q.phone, { text: '3000000001' });
    await ds.query(
      `UPDATE surveys SET respondent_phone = '3000000001' WHERE survey_id = $1`,
      [sQ9],
    );
    // Encuesta con una discrepancia abierta que la corrección vuelve obsoleta.
    sStale = await addSurvey({ extracted: true });
    await addResponse(sStale, q.age, { num: 45 });
    await ds.query(
      `INSERT INTO entity_field_discrepancies
         (entity_type, farmer_id, field, system_field, current_value, submitted_value, survey_id)
       VALUES ('farmer', $1, 'age', 'farmer.age', '40'::jsonb, '45'::jsonb, $2)`,
      [farmerId, sStale],
    );

    // Encuesta sin respuestas, una pública y una para la cola.
    sEmpty = await addSurvey();
    sPublic = await addSurvey({ origin: 'public', withFarm: false });
    await addResponse(sPublic, q.text, { text: 'pública' });
    sConc = await addSurvey({ withFarm: false });
    await addResponse(sConc, q.text, { text: 'antes' });

    // Criterio de inclusión sobre «Tiene agua» (spec 113).
    const crit = await http()
      .post('/api/selection-criteria')
      .set(auth('admin'))
      .send({
        name: NAME('Criterio'),
        description: 'Criterio de prueba del spec 118',
        phase: 'preselection',
        kind: 'inclusion',
        weight: 'mandatory',
        combination: 'all',
        departmentIds: [departmentId],
        cropIds: [],
        conditions: [
          { questionIds: [q.crit], operator: 'is_true', quantifier: 'any' },
        ],
      })
      .expect(201);
    criterionId = (crit.body as { criterionId: string }).criterionId;
  });

  afterAll(async () => {
    const safe = async (sql: string, params: unknown[] = []) => {
      try {
        await ds.query(sql, params);
      } catch (e) {
        console.warn('Limpieza e2e-118:', (e as Error).message);
      }
    };
    const [{ exists }] = await ds.query<{ exists: boolean }[]>(
      `SELECT to_regclass('response_correction_events') IS NOT NULL AS exists`,
    );
    if (exists) {
      await safe(
        `DELETE FROM response_correction_events WHERE survey_id = ANY($1::uuid[])`,
        [surveyIds],
      );
    }
    await safe(
      `DELETE FROM entity_field_discrepancies WHERE survey_id = ANY($1::uuid[])`,
      [surveyIds],
    );
    await safe(
      `DELETE FROM farm_criterion_override_events WHERE farm_id = $1`,
      [farmId],
    );
    await safe(`DELETE FROM farm_criterion_overrides WHERE farm_id = $1`, [
      farmId,
    ]);
    await safe(`DELETE FROM farm_selection_events WHERE farm_id = $1`, [
      farmId,
    ]);
    await safe(`DELETE FROM farm_selections WHERE farm_id = $1`, [farmId]);
    await safe(`DELETE FROM selection_criteria WHERE name LIKE $1`, [
      `Spec118 % ${RUN}`,
    ]);
    await safe(`DELETE FROM responses WHERE survey_id = ANY($1::uuid[])`, [
      surveyIds,
    ]);
    await safe(
      `DELETE FROM surveys_instruments WHERE survey_id = ANY($1::uuid[])`,
      [surveyIds],
    );
    await safe(`DELETE FROM surveys WHERE survey_id = ANY($1::uuid[])`, [
      surveyIds,
    ]);
    await safe(
      `DELETE FROM options_question WHERE question_id IN
         (SELECT question_id FROM questions WHERE section_id = ANY($1::uuid[]))`,
      [sectionIds],
    );
    await safe(`DELETE FROM questions WHERE section_id = ANY($1::uuid[])`, [
      sectionIds,
    ]);
    await safe(`DELETE FROM sections WHERE section_id = ANY($1::uuid[])`, [
      sectionIds,
    ]);
    await safe(
      `DELETE FROM instruments WHERE instrument_id = ANY($1::uuid[])`,
      [[instrumentId, otherInstrumentId]],
    );
    await safe(`DELETE FROM farmer_farms WHERE farmer_id = $1`, [farmerId]);
    await safe(`DELETE FROM farms WHERE farm_id = $1`, [farmId]);
    await safe(`DELETE FROM farmers WHERE id = $1`, [farmerId]);
    await safe(`DELETE FROM data_export_logs WHERE user_email LIKE $1`, [
      `${PREFIX}-%`,
    ]);
    await safe(`DELETE FROM api_keys WHERE name LIKE $1`, [`${PREFIX} %`]);
    await safe(`DELETE FROM users WHERE email LIKE $1`, [`${PREFIX}-%`]);
    await app.close();
  });

  describe('C01 — corregir cada tipo de pregunta', () => {
    it('open_text', async () => {
      await correct(sMain, q.text, { textValue: 'texto corregido' });
      const rows = rowsOf(await responses(sMain), q.text);
      expect(rows.map((r) => r.textValue)).toEqual(['texto corregido']);
    });

    it('numeric', async () => {
      await correct(sMain, q.num, { numericValue: 12.5 });
      expect(rowsOf(await responses(sMain), q.num)[0].numericValue).toBe(12.5);
    });

    it('yes_no', async () => {
      await correct(sMain, q.yes, { booleanValue: true });
      expect(rowsOf(await responses(sMain), q.yes)[0].booleanValue).toBe(true);
    });

    it('single_choice', async () => {
      await correct(sMain, q.single, { optionId: o.s2 });
      expect(rowsOf(await responses(sMain), q.single)[0].optionText).toBe('S2');
    });

    it('multiple_choice reemplaza todas las filas de la pregunta', async () => {
      await correct(sMain, q.multi, { optionIds: [o.m2, o.m3] });
      const texts = rowsOf(await responses(sMain), q.multi)
        .map((r) => r.optionText)
        .sort();
      expect(texts).toEqual(['M2', 'M3']);
    });

    it('numeric_with_unit cambia número y unidad', async () => {
      await correct(sMain, q.unit, { numericValue: 7, optionId: o.m2u });
      const [row] = rowsOf(await responses(sMain), q.unit);
      expect(row).toMatchObject({ numericValue: 7, optionText: 'm2' });
    });

    it('likert y compliance', async () => {
      await correct(sMain, q.likert, { optionId: o.l3 });
      await correct(sMain, q.compliance, { optionId: o.c2 });
      const body = await responses(sMain);
      expect(rowsOf(body, q.likert)[0].optionText).toBe('L3');
      expect(rowsOf(body, q.compliance)[0].optionText).toBe('C2');
    });

    it('«Otros» con texto', async () => {
      await correct(sMain, q.other, {
        optionId: o.oOther,
        textValue: 'Plátano hartón',
      });
      const [row] = rowsOf(await responses(sMain), q.other);
      expect(row).toMatchObject({
        optionText: 'Otro',
        isOther: true,
        textValue: 'Plátano hartón',
      });
    });
  });

  describe('C02 — historial inalterable', () => {
    it('un evento por corrección, con antes, después, motivo, autor y fecha', async () => {
      const items = (await corrections(sMain)).items.filter(
        (e) => e.questionId === q.text,
      );
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        reason: REASON,
        before: expect.objectContaining({
          textValue: 'texto original',
        }) as unknown,
        after: expect.objectContaining({
          textValue: 'texto corregido',
        }) as unknown,
      });
      expect(typeof items[0].userName).toBe('string');
      expect(typeof items[0].revision).toBe('number');
      expect(Number.isNaN(Date.parse(items[0].createdAt))).toBe(false);
    });

    it('el primer evento conserva el valor original de campo', async () => {
      await correct(sMain, q.text, { textValue: 'texto corregido dos veces' });
      const items = (await corrections(sMain)).items
        .filter((e) => e.questionId === q.text)
        .sort((a, b) => a.revision - b.revision);
      expect(items).toHaveLength(2);
      expect(items[0].before?.textValue).toBe('texto original');
      expect(items[1].before?.textValue).toBe('texto corregido');
    });

    it('no hay ruta para editar ni borrar un evento', async () => {
      const [event] = (await corrections(sMain)).items;
      expect(event).toBeDefined();
      const path = `/api/surveys/${sMain}/corrections/${event.correctionId}`;
      await http().patch(path).set(auth('admin')).send({}).expect(404);
      await http().put(path).set(auth('admin')).send({}).expect(404);
      await http().delete(path).set(auth('admin')).expect(404);
    });
  });

  describe('C03 — permisos', () => {
    it('POLLSTER recibe 403', async () => {
      await patch(
        sMain,
        q.num,
        { numericValue: 1, reason: REASON, expectedRevision: 0 },
        auth('pollster'),
      ).expect(403);
    });

    it('API key solo de lectura recibe 403', async () => {
      await patch(
        sMain,
        q.num,
        {
          numericValue: 1,
          reason: REASON,
          expectedRevision: await revision(sMain),
        },
        readKey,
      ).expect(403);
    });

    it('API key con write corrige', async () => {
      await correct(sMain, q.num, { numericValue: 13 }, writeKey);
      expect(rowsOf(await responses(sMain), q.num)[0].numericValue).toBe(13);
    });

    it('ADMIN también corrige', async () => {
      await correct(sMain, q.num, { numericValue: 14 }, auth('admin'));
    });
  });

  describe('C04 — validaciones (400)', () => {
    let rev = 0;
    beforeEach(async () => {
      rev = await revision(sMain);
    });
    const send = (questionId: string, value: Body, reason = REASON) =>
      patch(sMain, questionId, { ...value, reason, expectedRevision: rev });

    it.each(['', '     ', 'corto'])('motivo inválido «%s»', async (reason) => {
      await send(q.text, { textValue: 'x válido' }, reason).expect(400);
    });

    it('pregunta de otro instrumento → QUESTION_NOT_IN_SURVEY', async () => {
      const res = await send(q.foreign, { textValue: 'ajena' }).expect(400);
      expect(codeOf(res)).toBe('QUESTION_NOT_IN_SURVEY');
    });

    it('opción de otra pregunta → INVALID_CORRECTION_VALUE', async () => {
      const res = await send(q.single, { optionId: o.m1 }).expect(400);
      expect(codeOf(res)).toBe('INVALID_CORRECTION_VALUE');
    });

    it('opción archivada → INVALID_CORRECTION_VALUE', async () => {
      const res = await send(q.single, { optionId: o.s3 }).expect(400);
      expect(codeOf(res)).toBe('INVALID_CORRECTION_VALUE');
    });

    it('numeric_with_unit sin unidad → INVALID_CORRECTION_VALUE', async () => {
      const res = await send(q.unit, { numericValue: 3 }).expect(400);
      expect(codeOf(res)).toBe('INVALID_CORRECTION_VALUE');
    });

    it('sin valor → INVALID_CORRECTION_VALUE', async () => {
      const res = await send(q.yes, {}).expect(400);
      expect(codeOf(res)).toBe('INVALID_CORRECTION_VALUE');
    });

    it('campo que no corresponde al tipo → INVALID_CORRECTION_VALUE', async () => {
      const res = await send(q.yes, { textValue: 'sí' }).expect(400);
      expect(codeOf(res)).toBe('INVALID_CORRECTION_VALUE');
    });

    it('changeRequestId inexistente → 404 que nombra la solicitud', async () => {
      const res = await send(q.text, {
        textValue: 'otro valor',
        changeRequestId: UNKNOWN,
      }).expect(404);
      // Un 404 de «ruta inexistente» no basta: debe ser el de la solicitud de cambio.
      expect((res.body as { message?: string }).message).toMatch(
        /solicitud|change request/i,
      );
    });

    it('ningún rechazo dejó eventos', async () => {
      const items = (await corrections(sMain)).items.filter(
        (e) => e.questionId === q.foreign || e.questionId === q.unit,
      );
      expect(items.filter((e) => e.questionId === q.foreign)).toHaveLength(0);
      expect(items.filter((e) => e.questionId === q.unit)).toHaveLength(1);
    });
  });

  describe('C05 — conflictos (409)', () => {
    it('encuesta sin respuestas → SURVEY_NOT_SUBMITTED', async () => {
      const res = await patch(sEmpty, q.text, {
        textValue: 'nada que corregir',
        reason: REASON,
        expectedRevision: 0,
      }).expect(409);
      expect(codeOf(res)).toBe('SURVEY_NOT_SUBMITTED');
    });

    it('revisión desactualizada → CORRECTION_REVISION_CONFLICT con la actual', async () => {
      const current = await revision(sMain);
      const res = await patch(sMain, q.text, {
        textValue: 'con revisión vieja',
        reason: REASON,
        expectedRevision: current + 50,
      }).expect(409);
      expect(res.body).toMatchObject({
        code: 'CORRECTION_REVISION_CONFLICT',
        currentRevision: current,
      });
    });
  });

  describe('C06 — convivencia con la cola de sincronización', () => {
    const resend = (text: string) =>
      http()
        .post('/api/responses/batch')
        .set(auth('pollster'))
        .send([{ surveyId: sConc, questionId: q.text, textValue: text }]);

    it('un batch reenviado no revierte la corrección ni duplica filas', async () => {
      await correct(sConc, q.text, { textValue: 'después' });
      await resend('antes').expect(201);
      const rows = rowsOf(await responses(sConc), q.text);
      expect(rows.map((r) => r.textValue)).toEqual(['después']);
    });

    it('batch y corrección concurrentes se serializan', async () => {
      const expectedRevision = await revision(sConc);
      const [batch, fix] = await Promise.all([
        resend('antes'),
        patch(sConc, q.text, {
          textValue: 'final',
          reason: REASON,
          expectedRevision,
        }),
      ]);
      expect(batch.status).toBe(201);
      expect(fix.status).toBe(200);
      const rows = rowsOf(await responses(sConc), q.text);
      expect(rows.map((r) => r.textValue)).toEqual(['final']);
    });
  });

  describe('C07 — la ficha no se pisa: se crea una discrepancia', () => {
    it('corregir farmer.age deja la ficha en 40 y abre una discrepancia con 45', async () => {
      const before = await ds.query<Record<string, unknown>[]>(
        `SELECT * FROM farmers WHERE id = $1`,
        [farmerId],
      );
      const farmBefore = await ds.query<Record<string, unknown>[]>(
        `SELECT * FROM farms WHERE farm_id = $1`,
        [farmId],
      );

      const result = await correct(sMain, q.age, { numericValue: 45 });
      expect(result.discrepanciesCreated).toBeGreaterThanOrEqual(1);

      const after = await ds.query<Record<string, unknown>[]>(
        `SELECT * FROM farmers WHERE id = $1`,
        [farmerId],
      );
      const farmAfter = await ds.query<Record<string, unknown>[]>(
        `SELECT * FROM farms WHERE farm_id = $1`,
        [farmId],
      );
      expect(after).toEqual(before);
      expect(farmAfter).toEqual(farmBefore);

      const discrepancies = await ds.query<
        {
          status: string;
          submitted_value: string | null;
          response_id: string | null;
        }[]
      >(
        `SELECT status, submitted_value, response_id FROM entity_field_discrepancies
          WHERE survey_id = $1 AND system_field = 'farmer.age'`,
        [sMain],
      );
      expect(discrepancies).toHaveLength(1);
      expect(discrepancies[0].status).toBe('open');
      // jsonb numérico: llega como número, no como texto (igual que en la extracción del batch).
      expect(String(discrepancies[0].submitted_value)).toContain('45');
      // D2: una sola fila se actualiza en sitio, así que conserva su response_id.
      expect(discrepancies[0].response_id).toBe(ageResponseId);
    });
  });

  describe('C08 y C09 — criterios en vivo; la foto de la decisión no cambia', () => {
    it('la evaluación refleja la corrección y criteria_snapshot queda igual', async () => {
      await http()
        .put(`/api/unit-selections/${farmId}`)
        .set(auth())
        .send({
          status: 'included',
          reason: 'Decisión previa a la corrección',
          expectedVersion: 0,
        })
        .expect(200);
      const snapshot = async () =>
        ds.query<{ event_id: string; criteria_snapshot: unknown }[]>(
          `SELECT event_id, criteria_snapshot FROM farm_selection_events
            WHERE farm_id = $1 ORDER BY created_at`,
          [farmId],
        );
      const snapBefore = await snapshot();
      expect(snapBefore).toHaveLength(1);
      expect(await matrixAuto()).toBe('no_cumple');

      await correct(sMain, q.crit, { booleanValue: true });

      // C08
      expect(await matrixAuto()).toBe('cumple');
      // C09
      expect(await snapshot()).toEqual(snapBefore);
    });
  });

  describe('C10 — syncedAt no cambia', () => {
    it('la fecha de sincronización es la misma antes y después', async () => {
      const before = (await responses(sMain)).syncedAt;
      await correct(sMain, q.num, { numericValue: 15 });
      expect((await responses(sMain)).syncedAt).toBe(before);
    });
  });

  describe('C10 (Q9 = false) — corregir no cambia syncedAt', () => {
    it('una encuesta con respondiente aparte conserva su fecha de sincronización', async () => {
      const before = (await responses(sQ9)).syncedAt;
      await correct(sQ9, q.age, { numericValue: 41 });
      expect((await responses(sQ9)).syncedAt).toBe(before);
    });

    it('corregir el teléfono del respondiente lo actualiza en la encuesta sin cambiar syncedAt', async () => {
      const before = (await responses(sQ9)).syncedAt;
      await correct(sQ9, q.phone, { textValue: '3000000002' });
      const [row] = await ds.query<{ respondent_phone: string }[]>(
        `SELECT respondent_phone FROM surveys WHERE survey_id = $1`,
        [sQ9],
      );
      expect(row.respondent_phone).toBe('3000000002');
      expect((await responses(sQ9)).syncedAt).toBe(before);
    });
  });

  describe('Discrepancia obsoleta tras la corrección', () => {
    it('al coincidir con la ficha, la discrepancia abierta se cierra', async () => {
      await correct(sStale, q.age, { numericValue: 40 });
      const rows = await ds.query<{ status: string }[]>(
        `SELECT status FROM entity_field_discrepancies
          WHERE survey_id = $1 AND field = 'age'`,
        [sStale],
      );
      expect(rows).toEqual([{ status: 'dismissed' }]);
    });
  });

  describe('C11 — preguntas y encuestas no corregibles', () => {
    const expectNotAllowed = async (surveyId: string, questionId: string) => {
      const res = await patch(surveyId, questionId, {
        textValue: 'intento',
        reason: REASON,
        expectedRevision: await revision(surveyId),
      }).expect(400);
      expect(codeOf(res)).toBe('CORRECTION_NOT_ALLOWED');
    };

    it('multimedia', () => expectNotAllowed(sMain, q.image));
    it('identidad del productor (farmer.name)', () =>
      expectNotAllowed(sMain, q.identity));
    it('pregunta archivada', () => expectNotAllowed(sMain, q.archived));
    it('encuesta del canal público', () => expectNotAllowed(sPublic, q.text));
  });

  describe('C12 — lectura del historial', () => {
    beforeAll(async () => {
      await correct(sMain, q.sensitive, { textValue: 'sensible corregido' });
    });

    it('ADMIN y RESEARCHER lo ven completo', async () => {
      for (const role of ['admin', 'researcher']) {
        const body = await corrections(sMain, auth(role));
        expect(body.surveyId).toBe(sMain);
        expect(body.correctionRevision).toBeGreaterThan(0);
        const event = body.items.find((e) => e.questionId === q.sensitive);
        expect(event?.before?.textValue).toBe('sensible original');
      }
    });

    it('más reciente primero', async () => {
      const { items } = await corrections(sMain);
      const revisions = items.map((e) => e.revision);
      expect(revisions).toEqual([...revisions].sort((a, b) => b - a));
    });

    it('POLLSTER recibe 403', async () => {
      await http()
        .get(`/api/surveys/${sMain}/corrections`)
        .set(auth('pollster'))
        .expect(403);
    });

    it('con API key: sensibles redactados y sin autor', async () => {
      const { items } = await corrections(sMain, readKey);
      const sensitive = items.find((e) => e.questionId === q.sensitive);
      expect(sensitive).toMatchObject({
        valuesRedacted: true,
        before: null,
        after: null,
      });
      const plain = items.find((e) => e.questionId === q.num);
      expect(plain?.before).not.toBeNull();
      for (const e of items) expect(e).not.toHaveProperty('userName');
    });
  });

  describe('C13 — marca en GET /responses', () => {
    it('ADMIN ve correctionRevision y corrected por pregunta', async () => {
      const body = await responses(sMain, auth('admin'));
      expect(body.correctionRevision).toBeGreaterThan(0);
      expect(rowsOf(body, q.text)[0].corrected).toBe(true);
      expect(rowsOf(body, q.identity)[0].corrected).toBe(false);
    });

    it('ADMIN recibe `correctable`: false en identidad, archivada y multimedia', async () => {
      const body = (await responses(sMain, auth('admin'))) as ResponsesBody & {
        responses: (ResponseRow & { correctable?: boolean })[];
      };
      const flag = (qid: string) =>
        body.responses.find((r) => r.questionId === qid)?.correctable;
      expect(flag(q.text)).toBe(true);
      expect(flag(q.identity)).toBe(false);
      expect(flag(q.archived)).toBe(false);
    });

    it('el POLLSTER dueño también, sin historial', async () => {
      const body = await responses(sMain, auth('pollster'));
      expect(body.correctionRevision).toBeGreaterThan(0);
      expect(rowsOf(body, q.text)[0].corrected).toBe(true);
      expect(rowsOf(body, q.identity)[0].corrected).toBe(false);
      for (const row of body.responses) {
        expect(row).not.toHaveProperty('before');
        expect(row).not.toHaveProperty('reason');
        expect(row).not.toHaveProperty('correctable');
      }
    });
  });

  describe('C14 — marca «corregida» en los Excel', () => {
    it('la exportación de unidades productivas (spec 98) marca la corrección', async () => {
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
      // Cada hoja como matriz de textos: [fila][columna].
      const grids: string[][][] = workbook.worksheets.map((sheet) => {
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
      // La hoja ancha del instrumento trae la columna «Respuestas corregidas».
      const wide = grids.find((g) => g[0]?.includes('Respuestas corregidas'));
      expect(wide).toBeDefined();
      const col = wide![0].indexOf('Respuestas corregidas');
      // La encuesta que sale es la más reciente de la finca (la de la cola, C06),
      // cuya pregunta de texto fue corregida: su valor es el último corregido.
      const flagged = wide!.slice(1).map((r) => r[col] ?? '');
      expect(flagged.some((t) => t.includes(NAME('Texto')))).toBe(true);
      expect(wide!.slice(1).flat()).toContain('final');
    });
  });
});
