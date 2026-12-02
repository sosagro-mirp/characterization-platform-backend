/**
 * Spec 116 — borradores de criterios, API key y sensibilidad permanente.
 * `spec/116_borradores_criterios_mcp.md`. NACEN EN ROJO. Criterios C01–C16.
 *
 * ENTORNO: SOLO desarrollo (Neon `sosagro-dev`), NUNCA producción. Correr con
 * `--runInBand`. Todo lleva el prefijo `Spec116 … ${RUN}` / `e2e-116` y se
 * elimina en `afterAll` por SQL.
 */

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getOptionsToken } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import type { QueryRunner } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { AppModule } from '../src/app.module';

jest.setTimeout(180_000);

const PASSWORD = 'E2eTest1234!';
const RUN = Date.now().toString().slice(-6);
const NAME = (s: string) => `Spec116 ${s} ${RUN}`;
const UNKNOWN = '00000000-0000-4000-8000-000000000116';
const BASE = '/api/selection-criteria';
const DRAFTS = `${BASE}/drafts`;

type Body = Record<string, unknown>;
interface Draft {
  draftId: string;
  criterionId: string | null;
  baseVersion: number | null;
  definition: { name: string };
  authorName: string;
  resolved: {
    conditions: {
      questions: { text: string; instrumentName: string }[];
    }[];
  };
  status: string;
  origin: string;
  version: number;
  stale: boolean;
  problem: string | null;
  isSensitive: boolean;
}
interface Criterion {
  criterionId: string;
  name: string;
  version: number;
  definitionVersion: number;
  isSensitive: boolean;
  combination: string;
}
type Auth = Record<string, string>;

describe('Spec 116 — borradores de criterios (e2e)', () => {
  let app: INestApplication<App>;
  let ds: DataSource;
  const tokens: Record<string, string> = {};
  let writeKey: Auth;
  let readKey: Auth;
  let instrumentId: string;
  let sectionId: string;
  let questionId: string;
  let sensitiveId: string;

  const http = () => request(app.getHttpServer());
  const auth = (role = 'researcher'): Auth => ({
    Authorization: `Bearer ${tokens[role]}`,
  });
  const one = async (sql: string, params: unknown[] = []): Promise<string> =>
    (await ds.query<{ id: string }[]>(sql, params))[0].id;

  const question = (name: string, sensitive = false) =>
    one(
      `INSERT INTO questions (question_id, section_id, text, type_id, is_required, "order", is_sensitive)
       SELECT gen_random_uuid(), $1, $2, type_id, false, 1, $3
         FROM types_of_questions WHERE name = 'yes_no' RETURNING question_id AS id`,
      [sectionId, NAME(name), sensitive],
    );
  const condition = (id: string): Body => ({
    questionIds: [id],
    operator: 'is_true',
    quantifier: 'any',
  });
  const definition = (name: string, over: Body = {}): Body => ({
    name: NAME(name),
    phase: 'preselection',
    kind: 'inclusion',
    weight: 'mandatory',
    combination: 'all',
    departmentIds: [],
    cropIds: [],
    conditions: [condition(questionId)],
    ...over,
  });

  const create = async (name: string, over: Body = {}) =>
    (
      await http()
        .post(BASE)
        .set(auth())
        .send(definition(name, over))
        .expect(201)
    ).body as Criterion;
  const read = async (id: string) =>
    (await http().get(`${BASE}/${id}`).set(auth()).expect(200))
      .body as Criterion;
  const put = async (c: Criterion, body: Body) =>
    (
      await http()
        .put(`${BASE}/${c.criterionId}`)
        .set(auth())
        .send({ ...body, expectedVersion: c.version })
        .expect(200)
    ).body as Criterion;
  const post = (body: Body, as: Auth = auth()) =>
    http().post(DRAFTS).set(as).send(body);
  const draft = async (body: Body, as?: Auth) =>
    (await post(body, as).expect(201)).body as Draft;
  const getDraft = async (id: string) =>
    (await http().get(`${DRAFTS}/${id}`).set(auth()).expect(200)).body as Draft;
  const edit = (d: Draft, body: Body, as: Auth = auth()) =>
    http()
      .put(`${DRAFTS}/${d.draftId}`)
      .set(as)
      .send({ definition: body, expectedVersion: d.version });
  const act = (d: Draft, action: string, as: Auth = auth()) =>
    http()
      .post(`${DRAFTS}/${d.draftId}/${action}`)
      .set(as)
      .send({ expectedVersion: d.version });
  const publish = async (d: Draft) =>
    (await act(d, 'publish').expect(200)).body as Criterion;
  const count = async (sql: string, params: unknown[]) =>
    Number(
      (
        await ds.query<{ n: string }[]>(
          `SELECT count(*) AS n FROM ${sql}`,
          params,
        )
      )[0].n,
    );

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
      const email = `e2e-116-${role}@test.local`;
      await ds.query(`DELETE FROM users WHERE email = $1`, [email]);
      await ds.query(
        `INSERT INTO users (user_id, name, last_name, email, password, role_id, must_change_password)
         SELECT gen_random_uuid(), 'E2E', 'Spec116', $1, $2, role_id, false
           FROM roles WHERE name = $3`,
        [email, hash, role],
      );
      const login = await http()
        .post('/api/auth/login')
        .send({ email, password: PASSWORD })
        .expect(200);
      tokens[role] = (login.body as { accessToken: string }).accessToken;
    }
    const userId = await one(
      `SELECT user_id AS id FROM users WHERE email = 'e2e-116-admin@test.local'`,
    );
    const key = async (scopes: string[]): Promise<Auth> => {
      const res = await http()
        .post('/api/api-keys')
        .set(auth('admin'))
        .send({ name: `e2e-116 ${scopes.join('-')} ${RUN}`, scopes, userId })
        .expect(201);
      return { 'X-API-Key': (res.body as { key: string }).key };
    };
    writeKey = await key(['read', 'write']);
    readKey = await key(['read']);

    instrumentId = await one(
      `INSERT INTO instruments (instrument_id, name, version, publish_date, is_active, scope_level)
       VALUES (gen_random_uuid(), $1, 1, CURRENT_DATE, true, 'farm') RETURNING instrument_id AS id`,
      [NAME('Instrumento')],
    );
    sectionId = await one(
      `INSERT INTO sections (section_id, name, "order", instrument_id)
       VALUES (gen_random_uuid(), 'Spec116', 1, $1) RETURNING section_id AS id`,
      [instrumentId],
    );
    questionId = await question('Pregunta');
    sensitiveId = await question('Sensible', true);
  });

  afterAll(async () => {
    // Limpieza tolerante, pero nunca silenciosa.
    const safe = async (sql: string, params: unknown[]) => {
      try {
        await ds.query(sql, params);
      } catch (e) {
        console.warn('Limpieza e2e-116:', (e as Error).message);
      }
    };
    const like = [`Spec116 % ${RUN}`];
    await safe(`DELETE FROM towns WHERE name LIKE $1`, like);
    const [{ exists }] = await ds.query<{ exists: boolean }[]>(
      `SELECT to_regclass('selection_criterion_drafts') IS NOT NULL AS exists`,
    );
    if (exists) {
      await safe(
        `DELETE FROM selection_criterion_drafts WHERE definition->>'name' LIKE $1`,
        like,
      );
    }
    await safe(`DELETE FROM selection_criteria WHERE name LIKE $1`, like);
    await safe(`DELETE FROM questions WHERE section_id = $1`, [sectionId]);
    await safe(`DELETE FROM sections WHERE section_id = $1`, [sectionId]);
    await safe(`DELETE FROM instruments WHERE instrument_id = $1`, [
      instrumentId,
    ]);
    await safe(`DELETE FROM users WHERE email LIKE $1`, ['e2e-116-%']);
    await app.close();
  });

  describe('C01 y C02 — crear y editar', () => {
    it.each(['admin', 'researcher'])('%s crea uno nuevo', async (role) => {
      const d = await draft(
        { definition: definition('Nuevo'), note: 'Por qué' },
        auth(role),
      );
      expect(d).toMatchObject({
        criterionId: null,
        baseVersion: null,
        status: 'open',
        origin: 'user',
        version: 1,
        stale: false,
        problem: null,
      });
    });

    it('trae la definición resuelta con nombres', async () => {
      const d = await draft({ definition: definition('Resuelto') });
      expect(d.resolved.conditions[0].questions[0]).toMatchObject({
        text: NAME('Pregunta'),
        instrumentName: NAME('Instrumento'),
      });
    });

    it('PUT sin note la conserva y con null la quita', async () => {
      const d = await draft({ definition: definition('Nota'), note: 'A' });
      const kept = await edit(d, definition('Nota')).expect(200);
      expect((kept.body as { note: string }).note).toBe('A');
      const res = await http()
        .put(`${DRAFTS}/${d.draftId}`)
        .set(auth())
        .send({
          definition: definition('Nota'),
          note: null,
          expectedVersion: 2,
        })
        .expect(200);
      expect((res.body as { note: string | null }).note).toBeNull();
    });

    it('POLLSTER recibe 403', async () => {
      const p = auth('pollster');
      await http().get(DRAFTS).set(p).expect(403);
      await post({ definition: definition('Pollster') }, p).expect(403);
    });

    it('no toca el criterio, sus revisiones ni la matriz', async () => {
      const c = await create('Intacto');
      const d = await draft({
        criterionId: c.criterionId,
        definition: definition('Intacto', { combination: 'any' }),
      });
      await edit(d, definition('Intacto editado')).expect(200);
      expect(await read(c.criterionId)).toEqual(c);
      const revisions = await http()
        .get(`${BASE}/${c.criterionId}/revisions`)
        .set(auth())
        .expect(200);
      expect(revisions.body).toHaveLength(1);
      await draft({ definition: definition('Fuera de la matriz') });
      const res = await http().get(`${BASE}/matrix`).set(auth()).expect(200);
      const { criteria } = res.body as { criteria: Criterion[] };
      const names = criteria.map((x) => x.name);
      expect(names).toContain(NAME('Intacto'));
      expect(names).not.toContain(NAME('Intacto editado'));
      expect(names).not.toContain(NAME('Fuera de la matriz'));
    });
  });

  describe('C03 y C04 — rechazos', () => {
    it('400 por definición inválida, con el motivo', async () => {
      const res = await post({
        definition: definition('Inválido', {
          kind: 'exclusion',
          weight: 'desirable',
        }),
      }).expect(400);
      expect(JSON.stringify(res.body)).toContain('siempre es obligatorio');
    });

    it.each<[string, () => Body, string]>([
      ['sin definition', () => ({}), 'definition'],
      [
        'sortOrder',
        () => ({ definition: definition('X', { sortOrder: 1 }) }),
        'sortOrder',
      ],
      [
        'nota de más de 1000',
        () => ({ definition: definition('X'), note: 'x'.repeat(1001) }),
        'note',
      ],
    ])('400: %s', async (_name, body, text) => {
      const res = await post(body()).expect(400);
      expect(JSON.stringify(res.body)).toContain(text);
    });

    it('400 por status desconocido en la lista', async () => {
      const res = await http()
        .get(`${DRAFTS}?status=otro`)
        .set(auth())
        .expect(400);
      expect(JSON.stringify(res.body)).toContain('status must be');
    });

    it('dos altas simultáneas para el mismo criterio: una recibe 409', async () => {
      const c = await create('Simultáneo');
      const body = {
        criterionId: c.criterionId,
        definition: definition('Simultáneo'),
      };
      const both = await Promise.all([post(body), post(body)]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    });

    it('409 al editar uno desactualizado', async () => {
      const c = await create('Desfasado');
      const d = await draft({
        criterionId: c.criterionId,
        definition: definition('Desfasado'),
      });
      await put(c, definition('Desfasado'));
      await edit(d, definition('Desfasado')).expect(409);
      await act(d, 'discard').expect(200);
    });

    it('404 por criterio inexistente', async () => {
      const res = await post({
        criterionId: UNKNOWN,
        definition: definition('Sin criterio'),
      }).expect(404);
      expect(JSON.stringify(res.body)).toContain('Criterio no encontrado');
    });

    it('409 si el criterio está archivado o ya tiene un borrador', async () => {
      const c = await create('Ocupado');
      const body = {
        criterionId: c.criterionId,
        definition: definition('Ocupado'),
      };
      const d = await draft(body);
      await post(body).expect(409);
      await act(d, 'discard').expect(200);
      await http()
        .post(`${BASE}/${c.criterionId}/archive`)
        .set(auth())
        .expect(200);
      await post(body).expect(409);
    });

    it('409 por versión vieja o borrador cerrado', async () => {
      const d = await draft({ definition: definition('Versión') });
      const res = await edit(d, definition('Versión 2')).expect(200);
      const next = res.body as Draft;
      expect(next.version).toBe(2);
      await edit(d, definition('Versión vieja')).expect(409);
      await act(next, 'discard').expect(200);
      const closed = await getDraft(d.draftId);
      await edit(closed, definition('Cerrado')).expect(409);
    });
  });

  describe('C05 y C12 — publicar', () => {
    const firstRevision = async (id: string) =>
      (
        (await http().get(`${BASE}/${id}/revisions`).set(auth()).expect(200))
          .body as { definition: { draft: Body | null } }[]
      )[0].definition;

    it('uno nuevo crea el criterio en versión 1 y guarda su procedencia', async () => {
      const d = await draft({ definition: definition('Publicado') }, writeKey);
      const c = await publish(d);
      expect(c).toMatchObject({
        name: NAME('Publicado'),
        version: 1,
        definitionVersion: 1,
      });
      expect(await getDraft(d.draftId)).toMatchObject({
        status: 'published',
        criterionId: c.criterionId,
        baseVersion: 0,
        stale: false,
        problem: null,
      });
      expect((await firstRevision(c.criterionId)).draft).toMatchObject({
        draftId: d.draftId,
        origin: 'api_key',
        authorName: 'E2E Spec116',
      });
    });

    it('el de uno existente sube version y definitionVersion', async () => {
      const c = await create('Existente');
      const d = await draft({
        criterionId: c.criterionId,
        definition: definition('Existente', { combination: 'any' }),
      });
      expect(await publish(d)).toMatchObject({
        criterionId: c.criterionId,
        version: c.version + 1,
        definitionVersion: c.definitionVersion + 1,
        combination: 'any',
      });
    });

    it('publicar deja el mismo criterio que PUT', async () => {
      const pick = (c: Criterion) => {
        const body = JSON.parse(JSON.stringify(c)) as Body & {
          conditions: Body[];
        };
        for (const k of [
          'criterionId',
          'name',
          'sortOrder',
          'createdAt',
          'updatedAt',
        ])
          delete body[k];
        body.conditions.forEach((x) => delete x.conditionId);
        return body;
      };
      const change = { combination: 'any', description: 'Igual' };
      const a = await put(await create('Par A'), definition('Par A', change));
      const b = await create('Par B');
      const d = await draft({
        criterionId: b.criterionId,
        definition: definition('Par B', change),
      });
      expect(pick(await publish(d))).toEqual(pick(a));
    });

    it('editar, archivar y restaurar directamente dejan draft null', async () => {
      const c = await create('Directo');
      expect((await firstRevision(c.criterionId)).draft).toBeNull();
      for (const action of ['archive', 'restore']) {
        await http()
          .post(`${BASE}/${c.criterionId}/${action}`)
          .set(auth())
          .expect(200);
        expect((await firstRevision(c.criterionId)).draft).toBeNull();
      }
    });

    it('tras publicar se puede abrir otro borrador', async () => {
      const c = await publish(await draft({ definition: definition('Otro') }));
      const d = await draft({
        criterionId: c.criterionId,
        definition: definition('Otro'),
      });
      expect(d.baseVersion).toBe(1);
    });
  });

  describe('C06–C09 — guardas al publicar', () => {
    it.each(['publish', 'discard'])(
      'C06: %s con versión vieja o cerrado recibe 409',
      async (action) => {
        const d = await draft({ definition: definition(`Vieja ${action}`) });
        const res = await edit(d, definition(`Vieja ${action}`)).expect(200);
        await act(d, action).expect(409);
        await act(res.body as Draft, 'discard').expect(200);
        await act(await getDraft(d.draftId), action).expect(409);
        expect(
          await count(`selection_criteria WHERE name = $1`, [
            NAME(`Vieja ${action}`),
          ]),
        ).toBe(0);
      },
    );

    it('C07: si el criterio cambió, sale stale y publicar recibe 409', async () => {
      const c = await create('Cambió');
      const d = await draft({
        criterionId: c.criterionId,
        definition: definition('Cambió', { combination: 'any' }),
      });
      await put(c, definition('Cambió por otro'));
      expect((await getDraft(d.draftId)).stale).toBe(true);
      await act(d, 'publish').expect(409);
      expect((await read(c.criterionId)).name).toBe(NAME('Cambió por otro'));
    });

    it('C07: si se archivó, también', async () => {
      const c = await create('Archivado');
      const d = await draft({
        criterionId: c.criterionId,
        definition: definition('Archivado'),
      });
      await http()
        .post(`${BASE}/${c.criterionId}/archive`)
        .set(auth())
        .expect(200);
      expect((await getDraft(d.draftId)).stale).toBe(true);
      await act(d, 'publish').expect(409);
    });

    it('C08: si dejó de ser válida, sale problem y sigue abierto', async () => {
      const gone = await question('Borrada');
      const d = await draft({
        definition: definition('Problema', { conditions: [condition(gone)] }),
      });
      await ds.query(`DELETE FROM questions WHERE question_id = $1`, [gone]);
      expect((await getDraft(d.draftId)).problem).toMatch(/pregunta/i);
      await act(d, 'publish').expect(400);
      expect((await getDraft(d.draftId)).status).toBe('open');
    });

    it('C08: si publicar cambiaría lo revisado, sale problem y 400', async () => {
      const townOf = (name: string) =>
        one(
          `INSERT INTO towns (town_id, name, department_id)
           SELECT gen_random_uuid(), $1, department_id FROM departments LIMIT 1
           RETURNING town_id AS id`,
          [NAME(name)],
        );
      const kept = await townOf('Municipio A');
      const gone = await townOf('Municipio B');
      const field = {
        conditions: [
          {
            source: 'field',
            field: 'farm.town',
            operator: 'in',
            catalogIds: [kept, gone],
            quantifier: 'any',
          },
        ],
      };
      const c = await create('Valores', field);
      const d = await draft({
        criterionId: c.criterionId,
        definition: definition('Valores', field),
      });
      await ds.query(`DELETE FROM towns WHERE town_id = $1`, [gone]);
      expect((await getDraft(d.draftId)).problem).toBeTruthy();
      await act(d, 'publish').expect(400);
      expect((await read(c.criterionId)).version).toBe(c.version);
    });

    it('C08: vale una opción archivada que el criterio ya usaba', async () => {
      const q = await one(
        `INSERT INTO questions (question_id, section_id, text, type_id, is_required, "order")
         SELECT gen_random_uuid(), $1, $2, type_id, false, 1
           FROM types_of_questions WHERE name = 'single_choice' RETURNING question_id AS id`,
        [sectionId, NAME('Opciones')],
      );
      const option = await one(
        `INSERT INTO options_question (option_id, question_id, text)
         VALUES (gen_random_uuid(), $1, 'A') RETURNING option_id AS id`,
        [q],
      );
      const over = {
        conditions: [{ ...condition(q), operator: 'in', optionIds: [option] }],
      };
      const c = await create('Opción', over);
      await ds.query(
        `UPDATE options_question SET archived_at = now() WHERE option_id = $1`,
        [option],
      );
      const d = await draft({
        criterionId: c.criterionId,
        definition: definition('Opción', over),
      });
      expect(d.problem).toBeNull();
      await publish(d);
    });

    it('C09: publicar a la vez que se edita deja un solo ganador', async () => {
      const c = await create('Carrera');
      const d = await draft({
        criterionId: c.criterionId,
        definition: definition('Carrera'),
      });
      const both = await Promise.all([
        act(d, 'publish'),
        http()
          .put(`${BASE}/${c.criterionId}`)
          .set(auth())
          .send({ ...definition('Carrera'), expectedVersion: c.version }),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      expect((await read(c.criterionId)).version).toBe(c.version + 1);
    });

    it('C09: dos publicaciones simultáneas dejan un solo criterio', async () => {
      const d = await draft({ definition: definition('Doble') });
      const both = await Promise.all([act(d, 'publish'), act(d, 'publish')]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(
        await count(`selection_criteria WHERE name = $1`, [NAME('Doble')]),
      ).toBe(1);
    });
  });

  describe('C10 y C11 — API key', () => {
    it('con write crea y edita los suyos', async () => {
      const d = await draft({ definition: definition('Agente') }, writeKey);
      expect(d.origin).toBe('api_key');
      const res = await edit(d, definition('Agente 2'), writeKey).expect(200);
      expect((res.body as Draft).origin).toBe('api_key');
      await http().get(DRAFTS).set(writeKey).expect(200);
    });

    it('no edita los de una persona, ni publica, ni descarta', async () => {
      const d = await draft({ definition: definition('Persona') });
      await edit(d, definition('Persona'), writeKey).expect(403);
      const own = await draft({ definition: definition('Propio') }, writeKey);
      for (const action of ['publish', 'discard']) {
        await act(own, action, writeKey).expect(403);
      }
      expect((await getDraft(own.draftId)).status).toBe('open');
    });

    it('la vía directa sigue cerrada', async () => {
      const c = await create('Directa');
      await http()
        .post(BASE)
        .set(writeKey)
        .send(definition('Directa'))
        .expect(403);
      await http()
        .put(`${BASE}/${c.criterionId}`)
        .set(writeKey)
        .send({ ...definition('Directa'), expectedVersion: 1 })
        .expect(403);
    });

    it('con read no escribe, pero lee', async () => {
      await http().get(DRAFTS).set(readKey).expect(200);
      await post({ definition: definition('Solo lee') }, readKey).expect(403);
    });

    it('C11: si una persona lo edita, pasa a user y la key recibe 403', async () => {
      const d = await draft({ definition: definition('Tomado') }, writeKey);
      const res = await edit(d, definition('Tomado 2')).expect(200);
      const taken = res.body as Draft;
      expect(taken.origin).toBe('user');
      const byAdmin = await edit(taken, definition('Tomado'), auth('admin'));
      expect(byAdmin.status).toBe(200);
      // 403 por origen antes que 409 por versión vieja.
      await edit(taken, definition('Tomado 3'), writeKey).expect(403);
    });

    it('no puede declararse de otro origen', async () => {
      const res = await post(
        { definition: definition('Falso'), origin: 'user' },
        writeKey,
      ).expect(400);
      expect(JSON.stringify(res.body)).toContain('origin should not exist');
    });
  });

  describe('C13 — conservación', () => {
    it('los cerrados se listan por estado y no por defecto', async () => {
      const d = await draft({ definition: definition('Descartado') });
      await act(d, 'discard').expect(200);
      const ids = async (query: string) => {
        const res = await http().get(`${DRAFTS}${query}`).set(auth());
        return (res.body as Draft[]).map((x) => x.draftId);
      };
      expect(await ids('?status=discarded')).toContain(d.draftId);
      expect(await ids('')).not.toContain(d.draftId);
    });
  });

  describe('C14 — sensibilidad permanente', () => {
    const sensitive = () => ({ conditions: [condition(sensitiveId)] });

    it('sigue sensible al quitar el dato con PUT', async () => {
      const c = await create('Sensible PUT', sensitive());
      expect(c.isSensitive).toBe(true);
      expect((await put(c, definition('Sensible PUT'))).isSensitive).toBe(true);
    });

    it('sigue sensible al quitar el dato publicando', async () => {
      const c = await create('Sensible borrador', sensitive());
      const d = await draft({
        criterionId: c.criterionId,
        definition: definition('Sensible borrador'),
      });
      expect((await publish(d)).isSensitive).toBe(true);
    });

    it.each(['PUT', 'publicar'])(
      'sigue sensible al quitar la edad con %s',
      async (way) => {
        const c = await create(`Edad ${way}`, {
          conditions: [
            {
              source: 'field',
              field: 'farmer.age',
              operator: 'lte',
              value: 60,
              quantifier: 'any',
            },
          ],
        });
        const next = definition(`Edad ${way}`);
        const after =
          way === 'PUT'
            ? await put(c, next)
            : await publish(
                await draft({ criterionId: c.criterionId, definition: next }),
              );
        expect(after.isSensitive).toBe(true);
      },
    );

    it('sigue sensible si la pregunta se marcó después de crear el criterio', async () => {
      const q = await question('Marcada después');
      const c = await create('Marcado', { conditions: [condition(q)] });
      await ds.query(
        `UPDATE questions SET is_sensitive = true WHERE question_id = $1`,
        [q],
      );
      const next = await put(await read(c.criterionId), definition('Marcado'));
      expect(next.isSensitive).toBe(true);
    });

    it('uno que nunca lo tuvo no es sensible', async () => {
      const c = await create('Normal');
      expect((await put(c, definition('Normal'))).isSensitive).toBe(false);
    });

    it('el borrador anticipa si el criterio quedará sensible', async () => {
      const yes = await draft({ definition: definition('Sí', sensitive()) });
      const no = await draft({ definition: definition('No') });
      expect([yes.isSensitive, no.isSensitive]).toEqual([true, false]);
      const c = await create('Antes sensible', sensitive());
      const d = await draft({
        criterionId: c.criterionId,
        definition: definition('Antes sensible'),
      });
      expect(d.isSensitive).toBe(true);
    });

    it('un borrador sin publicar no marca el criterio', async () => {
      const c = await create('Sin publicar');
      await draft({
        criterionId: c.criterionId,
        definition: definition('Sin publicar', sensitive()),
      });
      expect((await read(c.criterionId)).isSensitive).toBe(false);
    });
  });

  describe('C15 — umbrales', () => {
    it('la matriz trae privacy, también por finca', async () => {
      const farmId = await one(`SELECT farm_id AS id FROM farms LIMIT 1`);
      const byFarm = await http()
        .get(`${BASE}/matrix/${farmId}`)
        .set(auth())
        .expect(200);
      expect((byFarm.body as { privacy: unknown }).privacy).toBeTruthy();
      const res = await http().get(`${BASE}/matrix`).set(auth()).expect(200);
      expect((res.body as { privacy: unknown }).privacy).toEqual({
        minCellSize: 5,
        minSampleThreshold: 5,
      });
    });
  });

  describe('C16 — migración', () => {
    const migration = () => {
      const path = '../src/migrations/1789500000000-Spec116CriterionDrafts';
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const exported = require(path) as Record<
        string,
        new () => Record<'up' | 'down', (qr: QueryRunner) => Promise<void>>
      >;
      return new exported.Spec116CriterionDrafts1789500000000();
    };
    /** Corre en una transacción que siempre se revierte. */
    async function sandbox(fn: (qr: QueryRunner) => Promise<void>) {
      const qr = ds.createQueryRunner();
      await qr.startTransaction();
      try {
        await fn(qr);
      } finally {
        await qr.rollbackTransaction();
        await qr.release();
      }
    }

    it('los CHECK rechazan estados imposibles', async () => {
      const c = await create('Check');
      const d = await draft({
        criterionId: c.criterionId,
        definition: definition('Check'),
      });
      for (const set of [
        `base_version = NULL`,
        `base_version = 0`,
        `status = 'published'`,
        `status = 'otro'`,
        `origin = 'otro'`,
        `closed_at = now()`,
      ]) {
        await sandbox(async (qr) => {
          await expect(
            qr.query(
              `UPDATE selection_criterion_drafts SET ${set} WHERE draft_id = $1`,
              [d.draftId],
            ),
          ).rejects.toThrow(/check constraint/);
        });
      }
    });

    it('down() aborta si hay borradores', async () => {
      await draft({ definition: definition('Down') });
      await sandbox(async (qr) => {
        await qr.query(`UPDATE selection_criteria SET ever_sensitive = false`);
        await expect(migration().down(qr)).rejects.toThrow(/Spec 116/);
      });
    });

    it('down() aborta si hay criterios marcados', async () => {
      await create('Marca', { conditions: [condition(sensitiveId)] });
      await sandbox(async (qr) => {
        await qr.query(`DELETE FROM selection_criterion_drafts`);
        await expect(migration().down(qr)).rejects.toThrow(/Spec 116/);
      });
    });

    it('up() inicializa ever_sensitive con las revisiones', async () => {
      const past = await create('Pasado', {
        conditions: [condition(sensitiveId)],
      });
      await put(past, definition('Pasado'));
      const normal = await create('Presente');
      await sandbox(async (qr) => {
        await qr.query(`DROP TABLE selection_criterion_drafts`);
        await qr.query(
          `ALTER TABLE selection_criteria DROP COLUMN ever_sensitive`,
        );
        await migration().up(qr);
        const rows = (await qr.query(
          `SELECT criterion_id, ever_sensitive FROM selection_criteria
            WHERE criterion_id = ANY($1::uuid[])`,
          [[past.criterionId, normal.criterionId]],
        )) as { criterion_id: string; ever_sensitive: boolean }[];
        const flag = (id: string) =>
          rows.find((r) => r.criterion_id === id)?.ever_sensitive;
        expect(flag(past.criterionId)).toBe(true);
        expect(flag(normal.criterionId)).toBe(false);
      });
    });
  });

  // Al final: agota el cupo de borradores de la API key.
  describe('C10 — cupo de borradores del agente', () => {
    it('el abierto número 21 de origen api_key recibe 409', async () => {
      let status = 201;
      for (let i = 0; i < 21 && status === 201; i++) {
        const body = { definition: definition(`Cupo ${i}`) };
        ({ status } = await post(body, writeKey));
      }
      expect(status).toBe(409);
      await draft({ definition: definition('Cupo de persona') });
    });
  });
});
