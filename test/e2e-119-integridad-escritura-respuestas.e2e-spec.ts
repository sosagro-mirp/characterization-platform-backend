/**
 * Spec 119 — dueño, pertenencia e idempotencia en la escritura de respuestas.
 * `spec/119_integridad_escritura_respuestas.md`. NACEN EN ROJO. Criterios C01–C16
 * (C17–C19 viven en el móvil).
 *
 * ENTORNO: SOLO desarrollo (Neon `sosagro-dev`), NUNCA producción. Correr con
 * `--runInBand`. Todo lleva el prefijo `Spec119 … ${RUN}` / `e2e-119` y se
 * elimina en `afterAll` por SQL.
 *
 * Montaje: encuestas, respuestas previas y adjuntos `uploaded` se crean por SQL
 * (no hay endpoint que marque un adjunto como subido sin R2). Las escrituras que
 * se prueban van siempre por la API.
 *
 * Modo de pertenencia (D4): la prueba cambia `process.env.RESPONSES_QUESTION_MEMBERSHIP`
 * entre casos, así que la implementación debe leer la variable en cada petición
 * (no al arrancar). El `warn` del modo `observe` (C15) se comprueba con un espía
 * sobre `Logger.prototype.warn` (auditoría 149).
 */

import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getOptionsToken } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { AppModule } from '../src/app.module';

jest.setTimeout(240_000);

const PASSWORD = 'E2eTest1234!';
const PREFIX = 'e2e-119';
const RUN = Date.now().toString().slice(-6);
const NAME = (s: string) => `Spec119 ${s} ${RUN}`;
const MEMBERSHIP_VAR = 'RESPONSES_QUESTION_MEMBERSHIP';

type Auth = Record<string, string>;
type Body = Record<string, unknown>;
type Role = 'admin' | 'researcher' | 'pollster' | 'pollster2';

interface ResponseRow {
  responseId: string;
}

describe('Spec 119 — integridad en la escritura de respuestas (e2e)', () => {
  let app: INestApplication<App>;
  let ds: DataSource;
  const tokens: Partial<Record<Role, string>> = {};
  const userIds: Partial<Record<Role, string>> = {};

  let instrumentId: string;
  let otherInstrumentId: string;
  const sectionIds: string[] = [];
  const surveyIds: string[] = [];
  const q: Record<string, string> = {};
  const originalMembership = process.env[MEMBERSHIP_VAR];

  const http = () => request(app.getHttpServer());
  const auth = (role: Role): Auth => ({
    Authorization: `Bearer ${tokens[role]}`,
  });
  const one = async (sql: string, params: unknown[] = []): Promise<string> =>
    (await ds.query<{ id: string }[]>(sql, params))[0].id;
  const codeOf = (res: request.Response) =>
    (res.body as { code?: string }).code;

  const addQuestion = (sectionId: string, type: string, text: string) =>
    one(
      `INSERT INTO questions (question_id, section_id, text, type_id, is_required, "order")
       SELECT gen_random_uuid(), $1, $2, type_id, false, 1
         FROM types_of_questions WHERE name = $3 RETURNING question_id AS id`,
      [sectionId, NAME(text), type],
    );

  /** Encuesta de campo del dueño indicado (`null` = sin dueño, anterior al spec 86). */
  const addSurvey = async (
    owner: Role | null,
    over: { origin?: string; sincronized?: boolean } = {},
  ) => {
    const id = await one(
      `INSERT INTO surveys (survey_id, sincronized, origin, user_id)
       VALUES (gen_random_uuid(), $1, $2, $3) RETURNING survey_id AS id`,
      [
        over.sincronized ?? false,
        over.origin ?? 'field',
        owner ? userIds[owner] : null,
      ],
    );
    await ds.query(
      `INSERT INTO surveys_instruments (survey_id, instrument_id) VALUES ($1, $2)`,
      [id, instrumentId],
    );
    surveyIds.push(id);
    return id;
  };

  const addResponse = (surveyId: string, questionId: string, text: string) =>
    one(
      `INSERT INTO responses (response_id, survey_id, question_id, text_value)
       VALUES (gen_random_uuid(), $1, $2, $3) RETURNING response_id AS id`,
      [surveyId, questionId, text],
    );

  /** Adjunto ya subido a R2 (`uploaded`), opcionalmente ligado a una respuesta. */
  const addAttachment = (
    surveyId: string,
    questionId: string,
    responseId: string | null = null,
  ) =>
    one(
      `INSERT INTO media_attachments (attachment_id, survey_id, question_id, response_id,
                                      storage_key, mime_type, status)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'image/jpeg', 'uploaded')
       RETURNING attachment_id AS id`,
      [surveyId, questionId, responseId, `${PREFIX}/${RUN}/${Date.now()}.jpg`],
    );

  const countResponses = async (surveyId: string, questionId?: string) => {
    const [{ count }] = await ds.query<{ count: number }[]>(
      `SELECT count(*)::int AS count FROM responses
        WHERE survey_id = $1 AND ($2::uuid IS NULL OR question_id = $2::uuid)`,
      [surveyId, questionId ?? null],
    );
    return count;
  };
  const attachmentResponse = async (attachmentId: string) =>
    (
      await ds.query<{ response_id: string | null }[]>(
        `SELECT response_id FROM media_attachments WHERE attachment_id = $1`,
        [attachmentId],
      )
    )[0].response_id;
  const isSynced = async (surveyId: string) =>
    (
      await ds.query<{ sincronized: boolean }[]>(
        `SELECT sincronized FROM surveys WHERE survey_id = $1`,
        [surveyId],
      )
    )[0].sincronized;

  const postOne = (body: Body, as: Auth) =>
    http().post('/api/responses').set(as).send(body);
  const postBatch = (body: Body[], as: Auth) =>
    http().post('/api/responses/batch').set(as).send(body);
  const patchSync = (surveyId: string, as: Auth) =>
    http().patch(`/api/surveys/${surveyId}/sync`).set(as);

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
    const roleOf: Record<Role, string> = {
      admin: 'admin',
      researcher: 'researcher',
      pollster: 'pollster',
      pollster2: 'pollster',
    };
    for (const role of Object.keys(roleOf) as Role[]) {
      const email = `${PREFIX}-${role}@test.local`;
      await ds.query(`DELETE FROM users WHERE email = $1`, [email]);
      userIds[role] = await one(
        `INSERT INTO users (user_id, name, last_name, email, password, role_id, must_change_password)
         SELECT gen_random_uuid(), 'E2E', 'Spec119', $1, $2, role_id, false
           FROM roles WHERE name = $3 RETURNING user_id AS id`,
        [email, hash, roleOf[role]],
      );
      const login = await http()
        .post('/api/auth/login')
        .send({ email, password: PASSWORD })
        .expect(200);
      tokens[role] = (login.body as { accessToken: string }).accessToken;
    }

    instrumentId = await one(
      `INSERT INTO instruments (instrument_id, name, version, publish_date, is_active)
       VALUES (gen_random_uuid(), $1, 1, CURRENT_DATE, true) RETURNING instrument_id AS id`,
      [NAME('Instrumento')],
    );
    const sectionId = await one(
      `INSERT INTO sections (section_id, name, "order", instrument_id)
       VALUES (gen_random_uuid(), $1, 1, $2) RETURNING section_id AS id`,
      [NAME('Sección'), instrumentId],
    );
    sectionIds.push(sectionId);
    q.text = await addQuestion(sectionId, 'open_text', 'Texto');
    q.text2 = await addQuestion(sectionId, 'open_text', 'Texto 2');
    q.image = await addQuestion(sectionId, 'image', 'Foto');
    q.image2 = await addQuestion(sectionId, 'image', 'Foto 2');

    otherInstrumentId = await one(
      `INSERT INTO instruments (instrument_id, name, version, publish_date, is_active)
       VALUES (gen_random_uuid(), $1, 1, CURRENT_DATE, true) RETURNING instrument_id AS id`,
      [NAME('Otro instrumento')],
    );
    const otherSectionId = await one(
      `INSERT INTO sections (section_id, name, "order", instrument_id)
       VALUES (gen_random_uuid(), $1, 1, $2) RETURNING section_id AS id`,
      [NAME('Otra sección'), otherInstrumentId],
    );
    sectionIds.push(otherSectionId);
    q.foreign = await addQuestion(otherSectionId, 'open_text', 'Ajena');
  });

  afterEach(() => {
    if (originalMembership === undefined) delete process.env[MEMBERSHIP_VAR];
    else process.env[MEMBERSHIP_VAR] = originalMembership;
  });

  afterAll(async () => {
    const safe = async (sql: string, params: unknown[] = []) => {
      try {
        await ds.query(sql, params);
      } catch (e) {
        console.warn('Limpieza e2e-119:', (e as Error).message);
      }
    };
    await safe(
      `DELETE FROM media_attachments WHERE survey_id = ANY($1::uuid[])`,
      [surveyIds],
    );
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
    await safe(`DELETE FROM users WHERE email LIKE $1`, [
      `${PREFIX}-%@test.local`,
    ]);
    await app.close();
  });

  // ─── Dueño (D1, D7) ──────────────────────────────────────────────────────

  it('C01 — un POLLSTER no escribe con el individual en la encuesta de otro (404, sin insertar)', async () => {
    const survey = await addSurvey('pollster2');
    const res = await postOne(
      { surveyId: survey, questionId: q.text, textValue: 'intruso' },
      auth('pollster'),
    );
    expect(res.status).toBe(404);
    expect(await countResponses(survey)).toBe(0);
  });

  it('C02 — el batch de un POLLSTER sobre una encuesta ajena con respuestas da 404 y no las devuelve', async () => {
    const survey = await addSurvey('pollster2', { sincronized: true });
    await addResponse(survey, q.text, 'Dato privado del otro encuestador');
    const res = await postBatch(
      [{ surveyId: survey, questionId: q.text, textValue: 'cualquier cosa' }],
      auth('pollster'),
    );
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain(
      'Dato privado del otro encuestador',
    );
    expect(await countResponses(survey)).toBe(1);
  });

  it('C03 — el batch de un POLLSTER sobre una encuesta ajena vacía da 404 y no inserta', async () => {
    const survey = await addSurvey('pollster2');
    const res = await postBatch(
      [{ surveyId: survey, questionId: q.text, textValue: 'intruso' }],
      auth('pollster'),
    );
    expect(res.status).toBe(404);
    expect(await countResponses(survey)).toBe(0);
  });

  it('C04 — un POLLSTER no marca como sincronizada una encuesta ajena (404)', async () => {
    const survey = await addSurvey('pollster2');
    const res = await patchSync(survey, auth('pollster'));
    expect(res.status).toBe(404);
    expect(await isSynced(survey)).toBe(false);
  });

  it('C05 — sobre una encuesta sin dueño, un POLLSTER escribe y la marca como sincronizada', async () => {
    const forOne = await addSurvey(null);
    await postOne(
      { surveyId: forOne, questionId: q.text, textValue: 'ok' },
      auth('pollster'),
    ).expect(201);

    const forBatch = await addSurvey(null);
    await postBatch(
      [{ surveyId: forBatch, questionId: q.text, textValue: 'ok' }],
      auth('pollster'),
    ).expect(201);
    await patchSync(forBatch, auth('pollster')).expect(200);
    expect(await isSynced(forBatch)).toBe(true);
  });

  it.each(['admin', 'researcher'] as const)(
    'C06 — %s escribe en la encuesta de un POLLSTER por los tres endpoints',
    async (role) => {
      const forOne = await addSurvey('pollster2');
      await postOne(
        { surveyId: forOne, questionId: q.text, textValue: 'ok' },
        auth(role),
      ).expect(201);

      const forBatch = await addSurvey('pollster2');
      await postBatch(
        [{ surveyId: forBatch, questionId: q.text, textValue: 'ok' }],
        auth(role),
      ).expect(201);
      await patchSync(forBatch, auth(role)).expect(200);
      expect(await isSynced(forBatch)).toBe(true);
    },
  );

  it('C07 — el dueño envía su batch, lo marca y el reenvío no duplica (regresión)', async () => {
    const survey = await addSurvey('pollster');
    const batch = [
      { surveyId: survey, questionId: q.text, textValue: 'uno' },
      { surveyId: survey, questionId: q.text2, textValue: 'dos' },
    ];
    await postBatch(batch, auth('pollster')).expect(201);
    await patchSync(survey, auth('pollster')).expect(200);

    const replay = await postBatch(batch, auth('pollster')).expect(201);
    expect(replay.body as ResponseRow[]).toHaveLength(2);
    expect(await countResponses(survey)).toBe(2);
  });

  // ─── Individual (D2) ─────────────────────────────────────────────────────

  it('C08 — el dueño crea la respuesta de una pregunta sin respuesta y liga el adjunto', async () => {
    const survey = await addSurvey('pollster', { sincronized: true });
    await addResponse(survey, q.text, 'ya sincronizada');
    const attachmentId = await addAttachment(survey, q.image);

    const res = await postOne(
      { surveyId: survey, questionId: q.image, attachmentId },
      auth('pollster'),
    ).expect(201);

    const { responseId } = res.body as ResponseRow;
    expect(responseId).toBeDefined();
    expect(await attachmentResponse(attachmentId)).toBe(responseId);
  });

  it('C09 — reenviar el mismo cuerpo devuelve la misma fila y no agrega otra', async () => {
    const survey = await addSurvey('pollster', { sincronized: true });
    const attachmentId = await addAttachment(survey, q.image);
    const body = { surveyId: survey, questionId: q.image, attachmentId };

    const first = await postOne(body, auth('pollster')).expect(201);
    const second = await postOne(body, auth('pollster')).expect(201);

    expect((second.body as ResponseRow).responseId).toBe(
      (first.body as ResponseRow).responseId,
    );
    expect(await countResponses(survey, q.image)).toBe(1);
  });

  it('C10 — una pregunta que ya tiene otra respuesta da 409 RESPONSE_ALREADY_EXISTS', async () => {
    const survey = await addSurvey('pollster', { sincronized: true });
    await addResponse(survey, q.text, 'original');

    const res = await postOne(
      { surveyId: survey, questionId: q.text, textValue: 'otra' },
      auth('pollster'),
    );
    expect(res.status).toBe(409);
    expect(codeOf(res)).toBe('RESPONSE_ALREADY_EXISTS');
    expect(await countResponses(survey, q.text)).toBe(1);
  });

  it('C11 — dos individuales idénticos y simultáneos dejan una sola fila', async () => {
    const survey = await addSurvey('pollster', { sincronized: true });
    const attachmentId = await addAttachment(survey, q.image);
    const body = { surveyId: survey, questionId: q.image, attachmentId };

    const [a, b] = await Promise.all([
      postOne(body, auth('pollster')),
      postOne(body, auth('pollster')),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(await countResponses(survey, q.image)).toBe(1);
  });

  // ─── Adjunto (D3) ────────────────────────────────────────────────────────

  it('C12 — un adjunto de otra encuesta o pregunta da 400 ATTACHMENT_MISMATCH (individual y batch)', async () => {
    const survey = await addSurvey('pollster');
    const elsewhere = await addSurvey('pollster');
    const otherSurveyAttachment = await addAttachment(elsewhere, q.image);
    const otherQuestionAttachment = await addAttachment(survey, q.image2);

    const one1 = await postOne(
      {
        surveyId: survey,
        questionId: q.image,
        attachmentId: otherSurveyAttachment,
      },
      auth('pollster'),
    );
    expect(one1.status).toBe(400);
    expect(codeOf(one1)).toBe('ATTACHMENT_MISMATCH');

    const batch = await postBatch(
      [
        { surveyId: survey, questionId: q.text, textValue: 'válida' },
        {
          surveyId: survey,
          questionId: q.image,
          attachmentId: otherQuestionAttachment,
        },
      ],
      auth('pollster'),
    );
    expect(batch.status).toBe(400);
    expect(codeOf(batch)).toBe('ATTACHMENT_MISMATCH');
    expect(await countResponses(survey)).toBe(0);
    expect(await attachmentResponse(otherSurveyAttachment)).toBeNull();
  });

  it('C13 — un adjunto ya ligado a otra respuesta da 400 ATTACHMENT_ALREADY_LINKED y no se reasigna', async () => {
    const survey = await addSurvey('pollster', { sincronized: true });
    const original = await addResponse(survey, q.image2, 'foto previa');
    const attachmentId = await addAttachment(survey, q.image, original);

    const res = await postOne(
      { surveyId: survey, questionId: q.image, attachmentId },
      auth('pollster'),
    );
    expect(res.status).toBe(400);
    expect(codeOf(res)).toBe('ATTACHMENT_ALREADY_LINKED');
    expect(await attachmentResponse(attachmentId)).toBe(original);
  });

  it('C13b — el batch rechaza un adjunto ya ligado y uno repetido en el mismo lote, sin guardar nada', async () => {
    const linkedSurvey = await addSurvey('pollster');
    const elsewhere = await addSurvey('pollster', { sincronized: true });
    const original = await addResponse(elsewhere, q.image, 'foto previa');
    // Ligado a otra respuesta pero declarado en esta encuesta y pregunta: solo
    // el enlace previo lo invalida.
    const linked = await addAttachment(linkedSurvey, q.image, original);
    const linkedRes = await postBatch(
      [{ surveyId: linkedSurvey, questionId: q.image, attachmentId: linked }],
      auth('pollster'),
    );
    expect(linkedRes.status).toBe(400);
    expect(codeOf(linkedRes)).toBe('ATTACHMENT_ALREADY_LINKED');
    expect(await countResponses(linkedSurvey)).toBe(0);
    expect(await attachmentResponse(linked)).toBe(original);

    const dupSurvey = await addSurvey('pollster');
    const free = await addAttachment(dupSurvey, q.image);
    const dupRes = await postBatch(
      [
        { surveyId: dupSurvey, questionId: q.image, attachmentId: free },
        { surveyId: dupSurvey, questionId: q.image, attachmentId: free },
      ],
      auth('pollster'),
    );
    expect(dupRes.status).toBe(400);
    expect(codeOf(dupRes)).toBe('ATTACHMENT_ALREADY_LINKED');
    expect(await countResponses(dupSurvey)).toBe(0);
    expect(await attachmentResponse(free)).toBeNull();
  });

  it('C07b — el alta y la marca no exponen los datos del dueño', async () => {
    const survey = await addSurvey('pollster');
    const res = await postBatch(
      [{ surveyId: survey, questionId: q.text, textValue: 'uno' }],
      auth('pollster'),
    ).expect(201);
    expect(JSON.stringify(res.body)).not.toContain(`${PREFIX}-pollster@`);
    const synced = await patchSync(survey, auth('pollster')).expect(200);
    expect(JSON.stringify(synced.body)).not.toContain(`${PREFIX}-pollster@`);
  });

  // ─── Pertenencia (D4) y encuestas públicas (D5) ──────────────────────────

  it('C14 — en modo enforce, una pregunta de otro instrumento da 400 QUESTION_NOT_IN_SURVEY', async () => {
    process.env[MEMBERSHIP_VAR] = 'enforce';

    const forOne = await addSurvey('pollster', { sincronized: true });
    const one1 = await postOne(
      { surveyId: forOne, questionId: q.foreign, textValue: 'ajena' },
      auth('pollster'),
    );
    expect(one1.status).toBe(400);
    expect(codeOf(one1)).toBe('QUESTION_NOT_IN_SURVEY');

    const forBatch = await addSurvey('pollster');
    const batch = await postBatch(
      [
        { surveyId: forBatch, questionId: q.text, textValue: 'válida' },
        { surveyId: forBatch, questionId: q.foreign, textValue: 'ajena' },
      ],
      auth('pollster'),
    );
    expect(batch.status).toBe(400);
    expect(codeOf(batch)).toBe('QUESTION_NOT_IN_SURVEY');
    expect(await countResponses(forBatch)).toBe(0);
  });

  it('C15 — sin la variable (observe), batch e individual se guardan y dejan un warn', async () => {
    delete process.env[MEMBERSHIP_VAR];
    const warn = jest.spyOn(Logger.prototype, 'warn');
    try {
      const survey = await addSurvey('pollster');
      await postBatch(
        [
          { surveyId: survey, questionId: q.text, textValue: 'válida' },
          { surveyId: survey, questionId: q.foreign, textValue: 'ajena' },
        ],
        auth('pollster'),
      ).expect(201);
      expect(await countResponses(survey)).toBe(2);

      const forOne = await addSurvey('pollster', { sincronized: true });
      await postOne(
        { surveyId: forOne, questionId: q.foreign, textValue: 'ajena' },
        auth('pollster'),
      ).expect(201);
      expect(await countResponses(forOne)).toBe(1);

      const messages = warn.mock.calls.map((c) => String(c[0]));
      for (const surveyId of [survey, forOne]) {
        expect(
          messages.some(
            (m) =>
              m.includes('[spec119] QUESTION_NOT_IN_SURVEY (observe)') &&
              m.includes(`surveyId=${surveyId}`) &&
              m.includes(`questionId=${q.foreign}`),
          ),
        ).toBe(true);
      }
    } finally {
      warn.mockRestore();
    }
  });

  it('C16 — individual y batch rechazan una encuesta pública con PUBLIC_SURVEY_NOT_WRITABLE', async () => {
    const survey = await addSurvey(null, { origin: 'public' });

    const one1 = await postOne(
      { surveyId: survey, questionId: q.text, textValue: 'x' },
      auth('admin'),
    );
    expect(one1.status).toBe(400);
    expect(codeOf(one1)).toBe('PUBLIC_SURVEY_NOT_WRITABLE');

    const batch = await postBatch(
      [{ surveyId: survey, questionId: q.text, textValue: 'x' }],
      auth('admin'),
    );
    expect(batch.status).toBe(400);
    expect(codeOf(batch)).toBe('PUBLIC_SURVEY_NOT_WRITABLE');
    expect(await countResponses(survey)).toBe(0);
  });
});
