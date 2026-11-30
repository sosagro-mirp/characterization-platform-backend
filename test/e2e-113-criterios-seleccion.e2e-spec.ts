/**
 * Spec 113 — criterios de preselección y selección de unidades productivas.
 * `spec/113_criterios_seleccion_unidades_productivas.md` (raíz del ecosistema).
 *
 * ESTAS PRUEBAS NACEN EN ROJO (enfoque test-first): no existen las tablas
 * `selection_criteria*` ni `farm_criterion_override*`, ni las columnas
 * `questions.is_sensitive` y `farm_selection_events.criteria_snapshot`, ni las
 * rutas `/selection-criteria`. Los endpoints responden 404.
 *
 * Criterios cubiertos: C01–C04, C06, C07, C12, C14–C16 y C19–C22. Los operadores,
 * la combinación y el resumen por fase están en
 * `src/selection-criteria/e2e-113-criteria-evaluator.spec.ts`; el libro, en
 * `src/selection-criteria/e2e-113-criteria-export.spec.ts`.
 *
 * ENTORNO: SOLO contra la base de desarrollo (`DATABASE_URL` activa del `.env`,
 * Neon `sosagro-dev`), NUNCA contra producción. Identidades con prefijo
 * `e2e-113`. Todo se elimina en `afterAll` (los criterios no tienen borrado por
 * API: se limpian por SQL).
 */

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getOptionsToken } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { AppModule } from '../src/app.module';

jest.setTimeout(180_000);

const TEST_PASSWORD = 'E2eTest1234!';
const PREFIX = 'e2e-113';
const RUN = Date.now().toString().slice(-6);

interface CriterionBody {
  criterionId: string;
  version: number;
  isSensitive: boolean;
}

interface MatrixResult {
  auto: string;
  effective: string;
  override: { status: string; stale: boolean; updatedAt: string } | null;
  conditions: { result: string; surveyIds: string[] }[];
}

interface MatrixBody {
  rows: {
    farmId: string;
    results: Record<string, MatrixResult>;
    summary: { preselection: { verdict: string } };
  }[];
}

interface LoginResponse {
  accessToken: string;
}

describe('Spec 113 — criterios de selección (e2e)', () => {
  let app: INestApplication<App>;
  let ds: DataSource;
  let adminToken: string;
  let researcherToken: string;
  let pollsterToken: string;

  let departmentId: string;
  let farmId: string;
  let farmOtherDeptId: string;
  let farmerId: string;
  let instrumentId: string;
  let sectionId: string;
  let yesNoQuestionId: string;
  let numericQuestionId: string;
  let unusedQuestionId: string;
  let surveyId: string;
  let criterionId: string;

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function ensureUser(role: string): Promise<string> {
    const email = `${PREFIX}-${role}@test.local`;
    const existing = await ds.query<{ user_id: string }[]>(
      `SELECT user_id FROM users WHERE email = $1`,
      [email],
    );
    if (!existing.length) {
      const roles = await ds.query<{ role_id: string }[]>(
        `SELECT role_id FROM roles WHERE name = $1`,
        [role],
      );
      const hash = await bcrypt.hash(TEST_PASSWORD, 10);
      await ds.query(
        `INSERT INTO users (user_id, name, last_name, email, password, role_id, must_change_password)
         VALUES (gen_random_uuid(), 'E2E', 'Spec113', $1, $2, $3, false)`,
        [email, hash, roles[0].role_id],
      );
    }
    const login = await http()
      .post('/api/auth/login')
      .send({ email, password: TEST_PASSWORD })
      .expect(200);
    return (login.body as LoginResponse).accessToken;
  }

  async function insertQuestion(text: string, type: string): Promise<string> {
    const [t] = await ds.query<{ type_id: string }[]>(
      `SELECT type_id FROM types_of_questions WHERE name = $1`,
      [type],
    );
    const [q] = await ds.query<{ question_id: string }[]>(
      `INSERT INTO questions (question_id, section_id, text, type_id, is_required, "order")
       VALUES (gen_random_uuid(), $1, $2, $3, false, 1) RETURNING question_id`,
      [sectionId, text, t.type_id],
    );
    return q.question_id;
  }

  /** Criterio de inclusión obligatorio: «sí» en la pregunta y número ≥ 2. */
  const criterionBody = (over: Record<string, unknown> = {}) => ({
    name: `Spec113 Criterio ${RUN}`,
    description: 'Criterio de prueba',
    phase: 'preselection',
    kind: 'inclusion',
    weight: 'mandatory',
    combination: 'all',
    departmentIds: [departmentId],
    cropIds: [],
    conditions: [
      {
        questionIds: [yesNoQuestionId],
        operator: 'is_true',
        quantifier: 'any',
      },
      {
        questionIds: [numericQuestionId],
        operator: 'gte',
        value: 2,
        quantifier: 'any',
      },
    ],
    ...over,
  });

  async function matrixRow(farm: string) {
    const res = await http()
      .get('/api/selection-criteria/matrix')
      .set(auth(researcherToken))
      .expect(200);
    const row = (res.body as MatrixBody).rows.find((r) => r.farmId === farm);
    expect(row).toBeDefined();
    return row!;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(getOptionsToken())
      .useValue([{ ttl: 60_000, limit: 100_000 }])
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    ds = moduleFixture.get(DataSource);

    adminToken = await ensureUser('admin');
    researcherToken = await ensureUser('researcher');
    pollsterToken = await ensureUser('pollster');

    // Dos departamentos con un municipio cada uno.
    const towns = await ds.query<{ town_id: string; department_id: string }[]>(
      `SELECT DISTINCT ON (department_id) town_id, department_id
         FROM towns ORDER BY department_id, name LIMIT 2`,
    );
    departmentId = towns[0].department_id;
    const [farm] = await ds.query<{ farm_id: string }[]>(
      `INSERT INTO farms (farm_id, name, town_id) VALUES (gen_random_uuid(), $1, $2)
       RETURNING farm_id`,
      [`Spec113 Finca ${RUN}`, towns[0].town_id],
    );
    farmId = farm.farm_id;
    const [other] = await ds.query<{ farm_id: string }[]>(
      `INSERT INTO farms (farm_id, name, town_id) VALUES (gen_random_uuid(), $1, $2)
       RETURNING farm_id`,
      [`Spec113 Otro depto ${RUN}`, towns[1].town_id],
    );
    farmOtherDeptId = other.farm_id;

    const [farmer] = await ds.query<{ id: string }[]>(
      `INSERT INTO farmers (id, name, document_id)
       VALUES (gen_random_uuid(), $1, $2) RETURNING id`,
      [`Spec113 Productor ${RUN}`, `113${RUN}01`],
    );
    farmerId = farmer.id;
    await ds.query(
      `INSERT INTO farmer_farms (farmer_id, farm_id, role, is_primary, source)
       VALUES ($1, $2, 'owner', true, 'e2e-113')`,
      [farmerId, farmId],
    );

    // Instrumento de nivel finca con tres preguntas.
    const [instrument] = await ds.query<{ instrument_id: string }[]>(
      `INSERT INTO instruments (instrument_id, name, version, publish_date, is_active, scope_level)
       VALUES (gen_random_uuid(), $1, 1, CURRENT_DATE, true, 'farm')
       RETURNING instrument_id`,
      [`Spec113 Instrumento ${RUN}`],
    );
    instrumentId = instrument.instrument_id;
    const [section] = await ds.query<{ section_id: string }[]>(
      `INSERT INTO sections (section_id, name, "order", instrument_id)
       VALUES (gen_random_uuid(), 'Spec113 Sección', 1, $1) RETURNING section_id`,
      [instrumentId],
    );
    sectionId = section.section_id;
    yesNoQuestionId = await insertQuestion('Spec113 ¿Tiene agua?', 'yes_no');
    numericQuestionId = await insertQuestion('Spec113 Hectáreas', 'numeric');
    unusedQuestionId = await insertQuestion('Spec113 Sin usar', 'open_text');

    // Encuesta contable: «sí» y 1 hectárea → el criterio queda parcial.
    const [survey] = await ds.query<{ survey_id: string }[]>(
      `INSERT INTO surveys (survey_id, sincronized, origin, farm_id, farmer_id)
       VALUES (gen_random_uuid(), true, 'field', $1, $2) RETURNING survey_id`,
      [farmId, farmerId],
    );
    surveyId = survey.survey_id;
    await ds.query(
      `INSERT INTO surveys_instruments (survey_id, instrument_id) VALUES ($1, $2)`,
      [surveyId, instrumentId],
    );
    await ds.query(
      `INSERT INTO responses (response_id, survey_id, question_id, boolean_value)
       VALUES (gen_random_uuid(), $1, $2, true)`,
      [surveyId, yesNoQuestionId],
    );
    await ds.query(
      `INSERT INTO responses (response_id, survey_id, question_id, numeric_value)
       VALUES (gen_random_uuid(), $1, $2, 1)`,
      [surveyId, numericQuestionId],
    );
  });

  afterAll(async () => {
    const safe = async (sql: string, params: unknown[] = []) => {
      try {
        await ds.query(sql, params);
      } catch {
        /* limpieza tolerante: hoy las tablas del spec aún no existen */
      }
    };
    const farms = [farmId, farmOtherDeptId];
    await safe(
      `DELETE FROM farm_criterion_override_events WHERE farm_id = ANY($1::uuid[])`,
      [farms],
    );
    await safe(
      `DELETE FROM farm_criterion_overrides WHERE farm_id = ANY($1::uuid[])`,
      [farms],
    );
    await safe(
      `DELETE FROM farm_selection_events WHERE farm_id = ANY($1::uuid[])`,
      [farms],
    );
    await safe(`DELETE FROM farm_selections WHERE farm_id = ANY($1::uuid[])`, [
      farms,
    ]);
    await safe(
      `DELETE FROM selection_criteria WHERE name LIKE $1`, // CASCADE a condiciones, ámbitos
      [`Spec113 %${RUN}%`],
    );
    await safe(`DELETE FROM responses WHERE survey_id = $1`, [surveyId]);
    await safe(`DELETE FROM surveys_instruments WHERE survey_id = $1`, [
      surveyId,
    ]);
    await safe(`DELETE FROM surveys WHERE survey_id = $1`, [surveyId]);
    await safe(`DELETE FROM questions WHERE section_id = $1`, [sectionId]);
    await safe(`DELETE FROM sections WHERE section_id = $1`, [sectionId]);
    await safe(`DELETE FROM instruments WHERE instrument_id = $1`, [
      instrumentId,
    ]);
    await safe(`DELETE FROM farmer_farms WHERE farmer_id = $1`, [farmerId]);
    await safe(`DELETE FROM farms WHERE farm_id = ANY($1::uuid[])`, [farms]);
    await safe(`DELETE FROM farmers WHERE id = $1`, [farmerId]);
    await safe(`DELETE FROM data_export_logs WHERE user_email LIKE $1`, [
      `${PREFIX}-%`,
    ]);
    await safe(`DELETE FROM users WHERE email LIKE $1`, [`${PREFIX}-%`]);
    await app.close();
  });

  describe('C21 y C22 — migración', () => {
    it('crea las tablas y columnas aditivas', async () => {
      const tables = await ds.query<{ table_name: string }[]>(
        `SELECT table_name FROM information_schema.tables
          WHERE table_name IN ('selection_criteria', 'selection_criterion_conditions',
            'selection_criterion_condition_questions', 'selection_criterion_revisions',
            'farm_criterion_overrides', 'farm_criterion_override_events')`,
      );
      expect(tables).toHaveLength(6);
      const columns = await ds.query<{ column_name: string }[]>(
        `SELECT column_name FROM information_schema.columns
          WHERE (table_name = 'questions' AND column_name = 'is_sensitive')
             OR (table_name = 'farm_selection_events' AND column_name = 'criteria_snapshot')`,
      );
      expect(columns).toHaveLength(2);
    });
  });

  describe('C01 y C03 — definición y validación', () => {
    it('POLLSTER recibe 403', async () => {
      await http()
        .post('/api/selection-criteria')
        .set(auth(pollsterToken))
        .send(criterionBody())
        .expect(403);
      await http()
        .get('/api/selection-criteria/matrix')
        .set(auth(pollsterToken))
        .expect(403);
    });

    it.each([
      [
        'operador incompatible con el tipo',
        {
          conditions: [
            {
              questionIds: [yesNoQuestionId],
              operator: 'gte',
              value: 1,
              quantifier: 'any',
            },
          ],
        },
      ],
      [
        'between invertido',
        {
          conditions: [
            {
              questionIds: [numericQuestionId],
              operator: 'between',
              value: 5,
              valueTo: 1,
              quantifier: 'any',
            },
          ],
        },
      ],
      [
        'preguntas de tipos mezclados',
        {
          conditions: [
            {
              questionIds: [yesNoQuestionId, numericQuestionId],
              operator: 'answered',
              quantifier: 'any',
            },
          ],
        },
      ],
      [
        'opción ajena a la pregunta',
        {
          conditions: [
            {
              questionIds: [yesNoQuestionId],
              operator: 'in',
              optionIds: ['00000000-0000-4000-8000-000000000000'],
              quantifier: 'any',
            },
          ],
        },
      ],
      ['exclusión + deseable', { kind: 'exclusion', weight: 'desirable' }],
    ])('400: %s', async (_label, over) => {
      await http()
        .post('/api/selection-criteria')
        .set(auth(adminToken))
        .send(criterionBody(over as Record<string, unknown>))
        .expect(400);
    });

    it('RESEARCHER lee el catálogo de departamentos para el ámbito (no lo edita)', async () => {
      await http()
        .get('/api/departments')
        .set(auth(researcherToken))
        .expect(200);
      await http()
        .post('/api/departments')
        .set(auth(researcherToken))
        .send({ name: `Spec113 Depto ${RUN}` })
        .expect(403);
      await http().get('/api/departments').set(auth(pollsterToken)).expect(403);
    });

    it('RESEARCHER crea un criterio con versión 1', async () => {
      const res = await http()
        .post('/api/selection-criteria')
        .set(auth(researcherToken))
        .send(criterionBody())
        .expect(201);
      const body = res.body as CriterionBody;
      expect(body.version).toBe(1);
      expect(body.isSensitive).toBe(false);
      criterionId = body.criterionId;
    });
  });

  describe('C06, C07 y C10 — matriz', () => {
    it('la finca con «sí» y 1 ha queda parcial, con la encuesta usada', async () => {
      const row = await matrixRow(farmId);
      const r = row.results[criterionId];
      expect(r.auto).toBe('parcial');
      expect(r.effective).toBe('parcial');
      expect(r.conditions.map((c) => c.result)).toEqual([
        'cumple',
        'no_cumple',
      ]);
      expect(r.conditions[0].surveyIds).toContain(surveyId);
      expect(row.summary.preselection.verdict).toBe('incompleta');
    });

    it('la finca de otro departamento sale no aplica', async () => {
      const row = await matrixRow(farmOtherDeptId);
      expect(row.results[criterionId].auto).toBe('no_aplica');
    });

    it('una encuesta no sincronizada no cuenta', async () => {
      await ds.query(
        `UPDATE surveys SET sincronized = false WHERE survey_id = $1`,
        [surveyId],
      );
      try {
        const row = await matrixRow(farmId);
        expect(row.results[criterionId].auto).toBe('sin_informacion');
      } finally {
        await ds.query(
          `UPDATE surveys SET sincronized = true WHERE survey_id = $1`,
          [surveyId],
        );
      }
    });

    it('detalle por finca y 404 para una finca inexistente', async () => {
      await http()
        .get(`/api/selection-criteria/matrix/${farmId}`)
        .set(auth(adminToken))
        .expect(200);
      await http()
        .get(
          '/api/selection-criteria/matrix/00000000-0000-4000-8000-000000000000',
        )
        .set(auth(adminToken))
        .expect(404);
    });
  });

  describe('C12 y C13 — ajuste manual', () => {
    const put = (body: Record<string, unknown>, token = researcherToken) =>
      http()
        .put(`/api/selection-criteria/${criterionId}/overrides/${farmId}`)
        .set(auth(token))
        .send(body);

    it('sin motivo responde 400', async () => {
      await put({ status: 'cumple', reason: '  ', expectedVersion: 0 }).expect(
        400,
      );
    });

    it('con motivo guarda el efectivo y conserva el automático', async () => {
      await put({
        status: 'cumple',
        reason: 'Verificado en visita',
        expectedVersion: 0,
      }).expect(200);
      const r = (await matrixRow(farmId)).results[criterionId];
      expect(r.auto).toBe('parcial');
      expect(r.effective).toBe('cumple');
      expect(r.override?.stale).toBe(false);
      // La fecha es el instante real, sin importar la zona horaria del servidor
      // (hallazgo del TC-014: salía desplazada 5 horas).
      const age = Date.now() - new Date(r.override!.updatedAt).getTime();
      expect(Math.abs(age)).toBeLessThan(2 * 60 * 1000);
    });

    it('una versión vieja recibe 409', async () => {
      await put({
        status: 'no_cumple',
        reason: 'Vieja',
        expectedVersion: 0,
      }).expect(409);
    });

    it('editar el criterio deja el ajuste desactualizado, sin perderlo', async () => {
      await http()
        .put(`/api/selection-criteria/${criterionId}`)
        .set(auth(adminToken))
        .send({
          ...criterionBody({ description: 'Editado' }),
          expectedVersion: 1,
        })
        .expect(200);
      const r = (await matrixRow(farmId)).results[criterionId];
      expect(r.effective).toBe('cumple');
      expect(r.override?.stale).toBe(true);
    });

    it('volver a automático queda en el historial', async () => {
      await put({
        status: null,
        reason: 'Se corrige en campo',
        expectedVersion: 1,
      }).expect(200);
      const res = await http()
        .get(`/api/selection-criteria/overrides/${farmId}/history`)
        .query({ criterionId })
        .set(auth(adminToken))
        .expect(200);
      const events = res.body as {
        fromStatus: string | null;
        toStatus: string | null;
        reason: string;
        userName: string;
      }[];
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({ fromStatus: 'cumple', toStatus: null });
      expect(events[1].userName).toBeTruthy();
    });
  });

  describe('C04 — versiones', () => {
    it('cada edición deja una revisión y una versión vieja recibe 409', async () => {
      const res = await http()
        .get(`/api/selection-criteria/${criterionId}/revisions`)
        .set(auth(adminToken))
        .expect(200);
      const revisions = res.body as { version: number; definition: unknown }[];
      expect(revisions.map((r) => r.version).sort()).toEqual([1, 2]);
      expect(revisions[0].definition).toBeTruthy();
      await http()
        .put(`/api/selection-criteria/${criterionId}`)
        .set(auth(adminToken))
        .send({ ...criterionBody(), expectedVersion: 1 })
        .expect(409);
    });
  });

  describe('C14 — snapshot en la decisión del spec 99', () => {
    it('la decisión no se bloquea y guarda criteria_snapshot', async () => {
      await http()
        .put(`/api/unit-selections/${farmId}`)
        .set(auth(researcherToken))
        .send({
          status: 'included',
          reason: 'Decisión humana',
          expectedVersion: 0,
        })
        .expect(200);
      const [event] = await ds.query<{ criteria_snapshot: unknown }[]>(
        `SELECT criteria_snapshot FROM farm_selection_events
          WHERE farm_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [farmId],
      );
      expect(JSON.stringify(event.criteria_snapshot)).toContain(criterionId);
    });
  });

  describe('C15 y C22 — preguntas', () => {
    it('una pregunta usada por un criterio no se borra (409 con el criterio)', async () => {
      const [q] = await ds.query<{ question_id: string }[]>(
        `INSERT INTO questions (question_id, section_id, text, type_id, is_required, "order")
         SELECT gen_random_uuid(), $1, 'Spec113 Sin respuestas', type_id, false, 2
           FROM types_of_questions WHERE name = 'yes_no' RETURNING question_id`,
        [sectionId],
      );
      await http()
        .post('/api/selection-criteria')
        .set(auth(adminToken))
        .send(
          criterionBody({
            name: `Spec113 Guarda ${RUN}`,
            conditions: [
              {
                questionIds: [q.question_id],
                operator: 'is_true',
                quantifier: 'any',
              },
            ],
          }),
        )
        .expect(201);
      const res = await http()
        .delete(`/api/sections/${sectionId}/questions/${q.question_id}`)
        .set(auth(adminToken))
        .expect(409);
      expect(JSON.stringify(res.body)).toContain('Spec113 Guarda');
    });

    it('una pregunta sin criterios sí se borra', async () => {
      await http()
        .delete(`/api/sections/${sectionId}/questions/${unusedQuestionId}`)
        .set(auth(adminToken))
        .expect((r) => expect([200, 204]).toContain(r.status));
    });

    it('marcar una pregunta como sensible vuelve sensible al criterio', async () => {
      await http()
        .patch(`/api/sections/${sectionId}/questions/${yesNoQuestionId}`)
        .set(auth(adminToken))
        .send({ isSensitive: true })
        .expect(200);
      const res = await http()
        .get(`/api/selection-criteria/${criterionId}`)
        .set(auth(adminToken))
        .expect(200);
      expect((res.body as CriterionBody).isSensitive).toBe(true);
    });
  });

  describe('Hallazgos de @reviewer (2026-11-26) — guardas y validación', () => {
    let farmerInstrumentId: string;
    let farmerQuestionId: string;

    beforeAll(async () => {
      const [instrument] = await ds.query<{ instrument_id: string }[]>(
        `INSERT INTO instruments (instrument_id, name, version, publish_date, is_active, scope_level)
         VALUES (gen_random_uuid(), $1, 1, CURRENT_DATE, true, 'farmer')
         RETURNING instrument_id`,
        [`Spec113 Instrumento productor ${RUN}`],
      );
      farmerInstrumentId = instrument.instrument_id;
      const [q] = await ds.query<{ question_id: string }[]>(
        `WITH s AS (
           INSERT INTO sections (section_id, name, "order", instrument_id)
           VALUES (gen_random_uuid(), 'Spec113 Sección productor', 1, $1)
           RETURNING section_id)
         INSERT INTO questions (question_id, section_id, text, type_id, is_required, "order")
         SELECT gen_random_uuid(), s.section_id, 'Spec113 ¿Productor con agua?', t.type_id, false, 1
           FROM s, types_of_questions t WHERE t.name = 'yes_no'
         RETURNING question_id`,
        [farmerInstrumentId],
      );
      farmerQuestionId = q.question_id;
    });

    afterAll(async () => {
      await ds.query(`DELETE FROM api_keys WHERE name LIKE $1`, [`e2e-113%`]);
      await ds.query(`DELETE FROM selection_criteria WHERE name = $1`, [
        `Spec113 Sección ${RUN}`,
      ]);
      await ds.query(
        `DELETE FROM questions WHERE section_id IN
           (SELECT section_id FROM sections WHERE instrument_id = $1)`,
        [farmerInstrumentId],
      );
      await ds.query(`DELETE FROM sections WHERE instrument_id = $1`, [
        farmerInstrumentId,
      ]);
      await ds.query(`DELETE FROM instruments WHERE instrument_id = $1`, [
        farmerInstrumentId,
      ]);
    });

    it('400: preguntas equivalentes de instrumentos con alcances distintos', async () => {
      await http()
        .post('/api/selection-criteria')
        .set(auth(adminToken))
        .send(
          criterionBody({
            name: `Spec113 Alcances ${RUN}`,
            conditions: [
              {
                questionIds: [yesNoQuestionId, farmerQuestionId],
                operator: 'is_true',
                quantifier: 'any',
              },
            ],
          }),
        )
        .expect(400);
    });

    it('400: ajuste sin el campo status (null es explícito)', async () => {
      await http()
        .put(`/api/selection-criteria/${criterionId}/overrides/${farmId}`)
        .set(auth(adminToken))
        .send({ reason: 'Sin status', expectedVersion: 0 })
        .expect(400);
    });

    it('409: cambiar el tipo de una pregunta usada por un criterio', async () => {
      const [numeric] = await ds.query<{ type_id: string }[]>(
        `SELECT type_id FROM types_of_questions WHERE name = 'numeric'`,
      );
      const res = await http()
        .patch(`/api/sections/${sectionId}/questions/${yesNoQuestionId}`)
        .set(auth(adminToken))
        .send({ typeId: numeric.type_id })
        .expect(409);
      expect(JSON.stringify(res.body)).toContain('Spec113 Criterio');
    });

    it('409: borrar una opción usada por un criterio', async () => {
      const [q] = await ds.query<{ question_id: string }[]>(
        `INSERT INTO questions (question_id, section_id, text, type_id, is_required, "order")
         SELECT gen_random_uuid(), $1, 'Spec113 Opción única', type_id, false, 3
           FROM types_of_questions WHERE name = 'single_choice' RETURNING question_id`,
        [sectionId],
      );
      const [option] = await ds.query<{ option_id: string }[]>(
        `INSERT INTO options_question (option_id, question_id, text)
         VALUES (gen_random_uuid(), $1, 'Spec113 Sí') RETURNING option_id`,
        [q.question_id],
      );
      await http()
        .post('/api/selection-criteria')
        .set(auth(adminToken))
        .send(
          criterionBody({
            name: `Spec113 Opción ${RUN}`,
            conditions: [
              {
                questionIds: [q.question_id],
                operator: 'in',
                optionIds: [option.option_id],
                quantifier: 'any',
              },
            ],
          }),
        )
        .expect(201);
      const res = await http()
        .delete(`/api/questions/${q.question_id}/options/${option.option_id}`)
        .set(auth(adminToken))
        .expect(409);
      expect(JSON.stringify(res.body)).toContain('Spec113 Opción');
    });

    it('409: borrar la sección de una pregunta usada por un criterio', async () => {
      // Sección sin respuestas, para que la guarda que responda sea la de criterios.
      await http()
        .post('/api/selection-criteria')
        .set(auth(adminToken))
        .send(
          criterionBody({
            name: `Spec113 Sección ${RUN}`,
            departmentIds: [],
            conditions: [
              {
                questionIds: [farmerQuestionId],
                operator: 'is_true',
                quantifier: 'any',
              },
            ],
          }),
        )
        .expect(201);
      const [farmerSection] = await ds.query<{ section_id: string }[]>(
        `SELECT section_id FROM sections WHERE instrument_id = $1`,
        [farmerInstrumentId],
      );
      const res = await http()
        .delete(
          `/api/instruments/${farmerInstrumentId}/sections/${farmerSection.section_id}`,
        )
        .set(auth(adminToken))
        .expect(409);
      expect(JSON.stringify(res.body)).toContain('Spec113');
    });

    it('409: borrar un instrumento con preguntas usadas por un criterio', async () => {
      // El criterio «Spec113 Sección» usa la pregunta de este instrumento.
      const res = await http()
        .delete(`/api/instruments/${farmerInstrumentId}`)
        .set(auth(adminToken))
        .expect(409);
      expect(JSON.stringify(res.body)).toContain('Spec113 Sección');
    });

    it('una opción archivada que el criterio ya usaba sigue permitiendo editarlo', async () => {
      const [q] = await ds.query<{ question_id: string }[]>(
        `INSERT INTO questions (question_id, section_id, text, type_id, is_required, "order")
         SELECT gen_random_uuid(), $1, 'Spec113 Opción archivable', type_id, false, 4
           FROM types_of_questions WHERE name = 'single_choice' RETURNING question_id`,
        [sectionId],
      );
      const [option] = await ds.query<{ option_id: string }[]>(
        `INSERT INTO options_question (option_id, question_id, text)
         VALUES (gen_random_uuid(), $1, 'Spec113 Vieja') RETURNING option_id`,
        [q.question_id],
      );
      const body = criterionBody({
        name: `Spec113 Archivada ${RUN}`,
        conditions: [
          {
            questionIds: [q.question_id],
            operator: 'in',
            optionIds: [option.option_id],
            quantifier: 'any',
          },
        ],
      });
      const created = await http()
        .post('/api/selection-criteria')
        .set(auth(adminToken))
        .send(body)
        .expect(201);
      const id = (created.body as CriterionBody).criterionId;
      await http()
        .patch(
          `/api/questions/${q.question_id}/options/${option.option_id}/archive`,
        )
        .set(auth(adminToken))
        .expect(200);
      const edited = await http()
        .put(`/api/selection-criteria/${id}`)
        .set(auth(adminToken))
        .send({
          ...body,
          description: 'Editado tras archivar',
          expectedVersion: 1,
        })
        .expect(200);
      expect((edited.body as { warnings: string[] }).warnings).toContain(
        'opcion_archivada',
      );
      // Un criterio nuevo no puede elegir la opción archivada.
      await http()
        .post('/api/selection-criteria')
        .set(auth(adminToken))
        .send({ ...body, name: `Spec113 Archivada nueva ${RUN}` })
        .expect(400);

      // Archivar dos veces no crea una revisión vacía.
      await http()
        .post(`/api/selection-criteria/${id}/archive`)
        .set(auth(adminToken))
        .expect(200);
      const once = await http()
        .get(`/api/selection-criteria/${id}/revisions`)
        .set(auth(adminToken))
        .expect(200);
      await http()
        .post(`/api/selection-criteria/${id}/archive`)
        .set(auth(adminToken))
        .expect(200);
      const twice = await http()
        .get(`/api/selection-criteria/${id}/revisions`)
        .set(auth(adminToken))
        .expect(200);
      expect((twice.body as unknown[]).length).toBe(
        (once.body as unknown[]).length,
      );
    });

    it('una API key lee pero no escribe (@JwtOnly)', async () => {
      const created = await http()
        .post('/api/api-keys')
        .set(auth(adminToken))
        .send({
          name: `e2e-113 ${RUN}`,
          scopes: ['read', 'write'],
          userId: (
            await ds.query<{ user_id: string }[]>(
              `SELECT user_id FROM users WHERE email = $1`,
              [`${PREFIX}-admin@test.local`],
            )
          )[0].user_id,
        })
        .expect(201);
      const key = (created.body as { key: string }).key;
      await http()
        .get('/api/selection-criteria/matrix')
        .set('X-API-Key', key)
        .expect(200);
      await http()
        .post('/api/selection-criteria')
        .set('X-API-Key', key)
        .send(criterionBody({ name: `Spec113 Por key ${RUN}` }))
        .expect(403);
      await http()
        .put(`/api/selection-criteria/${criterionId}/overrides/${farmId}`)
        .set('X-API-Key', key)
        .send({ status: 'cumple', reason: 'Por key', expectedVersion: 0 })
        .expect(403);
    });
  });

  describe('C16 — borrado de la finca protegido', () => {
    it('la vista previa de la cascada explica los ajustes', async () => {
      await http()
        .put(`/api/selection-criteria/${criterionId}/overrides/${farmId}`)
        .set(auth(adminToken))
        // Volver a automático borró la fila vigente: el ajuste nuevo parte de 0.
        .send({
          status: 'cumple',
          reason: 'Para la guarda',
          expectedVersion: 0,
        })
        .expect(200);
      const preview = await http()
        .get(`/api/farmers/${farmerId}/deletion-preview`)
        .set(auth(adminToken))
        .expect(200);
      expect(JSON.stringify(preview.body)).toMatch(/criteri/i);
    });
  });

  describe('C19 y C20 — exportación y rendimiento', () => {
    it('exporta el xlsx y lo registra con export_type selection_criteria', async () => {
      await http()
        .post('/api/selection-criteria/export')
        .set(auth(researcherToken))
        .send({ farmIds: [farmId, farmOtherDeptId], filters: {} })
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => callback(null, Buffer.concat(chunks)));
        })
        .expect(201);
      const [log] = await ds.query<
        { export_type: string; row_count: number; file_sha256: string }[]
      >(
        `SELECT export_type, row_count, file_sha256 FROM data_export_logs
          WHERE user_email = $1 ORDER BY created_at DESC LIMIT 1`,
        [`${PREFIX}-researcher@test.local`],
      );
      expect(log.export_type).toBe('selection_criteria');
      expect(log.row_count).toBe(2);
      expect(log.file_sha256).toHaveLength(64);
    });

    it('la matriz responde en menos de 1 s y no persiste resultados automáticos', async () => {
      // Mediana de tres tras un calentamiento: una sola medición contra Neon
      // fluctúa por la red (picos de 0,8–1,3 s con ~0,36 s típicos).
      const timed = async () => {
        const started = Date.now();
        await http()
          .get('/api/selection-criteria/matrix')
          .set(auth(adminToken))
          .expect(200);
        return Date.now() - started;
      };
      await timed();
      const times = [await timed(), await timed(), await timed()].sort(
        (a, b) => a - b,
      );
      expect(times[1]).toBeLessThan(1000);
      const tables = await ds.query<{ table_name: string }[]>(
        `SELECT table_name FROM information_schema.tables
          WHERE table_name LIKE '%criteri%result%'`,
      );
      expect(tables).toHaveLength(0);
    });
  });

  describe('C01 — archivar y restaurar', () => {
    it('archivado no sale en la matriz; restaurado vuelve', async () => {
      await http()
        .post(`/api/selection-criteria/${criterionId}/archive`)
        .set(auth(researcherToken))
        .expect((r) => expect([200, 201]).toContain(r.status));
      expect((await matrixRow(farmId)).results[criterionId]).toBeUndefined();
      await http()
        .post(`/api/selection-criteria/${criterionId}/restore`)
        .set(auth(researcherToken))
        .expect((r) => expect([200, 201]).toContain(r.status));
      expect((await matrixRow(farmId)).results[criterionId]).toBeDefined();
      // No existe borrado de criterios por API.
      await http()
        .delete(`/api/selection-criteria/${criterionId}`)
        .set(auth(adminToken))
        .expect(404);
    });

    // Decisión del 2026-11-26: archivar o restaurar no cambia la definición,
    // así que no desactualiza los ajustes manuales.
    it('archivar y restaurar no deja el ajuste desactualizado', async () => {
      const r = (await matrixRow(farmId)).results[criterionId];
      expect(r.override).not.toBeNull();
      expect(r.override?.stale).toBe(false);
    });
  });

  describe('Orden de los criterios (decisión del 2026-11-26)', () => {
    it('reordenar no sube la versión ni deja revisión', async () => {
      const before = await http()
        .get(`/api/selection-criteria/${criterionId}`)
        .set(auth(adminToken))
        .expect(200);
      const revisionsBefore = await http()
        .get(`/api/selection-criteria/${criterionId}/revisions`)
        .set(auth(adminToken))
        .expect(200);
      await http()
        .put('/api/selection-criteria/order')
        .set(auth(pollsterToken))
        .send({ criterionIds: [criterionId] })
        .expect(403);
      await http()
        .put('/api/selection-criteria/order')
        .set(auth(researcherToken))
        .send({ criterionIds: [criterionId] })
        .expect(200);
      const after = await http()
        .get(`/api/selection-criteria/${criterionId}`)
        .set(auth(adminToken))
        .expect(200);
      expect(
        (after.body as CriterionBody & { sortOrder: number }).sortOrder,
      ).toBe(1);
      expect((after.body as CriterionBody).version).toBe(
        (before.body as CriterionBody).version,
      );
      const revisionsAfter = await http()
        .get(`/api/selection-criteria/${criterionId}/revisions`)
        .set(auth(adminToken))
        .expect(200);
      expect((revisionsAfter.body as unknown[]).length).toBe(
        (revisionsBefore.body as unknown[]).length,
      );
    });
  });
});
