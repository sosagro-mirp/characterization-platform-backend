/**
 * Spec 115 — criterios sobre campos de la ficha (API y matriz).
 * `spec/115_criterios_campos_ficha.md`. NACEN EN ROJO, salvo C18, el 403
 * del POLLSTER y «pregunta sin preguntas», que protegen lo existente.
 *
 * Criterios cubiertos: C01–C14 (C14: hoja Preguntas), C17 y C18. Los casos de
 * `any_known` y `fallback` dependen del spec 114.
 *
 * ENTORNO: SOLO desarrollo (Neon `sosagro-dev`), NUNCA producción. Correr con
 * `--runInBand`. Todo lleva el prefijo `Spec115 … ${RUN}` / `e2e-115` y se
 * elimina en `afterAll` por SQL. El departamento y los municipios que se borran
 * son propios de la prueba: nunca se toca el catálogo real.
 */

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getOptionsToken } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import type { QueryRunner } from 'typeorm';
import * as bcrypt from 'bcrypt';
import ExcelJS from 'exceljs';
import { AppModule } from '../src/app.module';

jest.setTimeout(180_000);

const PASSWORD = 'E2eTest1234!';
const RUN = Date.now().toString().slice(-6);
const NAME = (s: string) => `Spec115 ${s} ${RUN}`;
const UNKNOWN = '00000000-0000-4000-8000-000000000115';

interface Condition {
  source: string;
  field: string | null;
  quantifier: string;
  warnings: string[];
  catalogIds: string[];
  catalogValues: { id: string; name: string }[];
  questions: unknown[];
}
interface Criterion {
  criterionId: string;
  version: number;
  definitionVersion: number;
  isSensitive: boolean;
  conditions: Condition[];
}
interface Cell {
  auto: string;
  override: { status: string; stale: boolean } | null;
  conditions: {
    result: string;
    warnings: string[];
    units: {
      source?: string;
      unitType: string;
      surveyId: string | null;
      value: string | null;
      result: string;
    }[];
  }[];
}
interface FieldDef {
  field: string;
  operators: string[];
  isSensitive: boolean;
  values: { id: string; name: string; group: string | null }[] | null;
}
type Body = Record<string, unknown>;

describe('Spec 115 — campos de la ficha (e2e)', () => {
  let app: INestApplication<App>;
  let ds: DataSource;
  const tokens: Record<string, string> = {};
  let apiKey: string;
  let deptId: string;
  let townA: string;
  let townB: string;
  let cafe: string;
  let cacao: string;
  let questionId: string;
  let optionlessInstrument: string;
  const farms: string[] = [];
  const farmers: string[] = [];

  const http = () => request(app.getHttpServer());
  const auth = (role = 'researcher') => ({
    Authorization: `Bearer ${tokens[role]}`,
  });
  const one = async (sql: string, params: unknown[] = []): Promise<string> =>
    (await ds.query<{ id: string }[]>(sql, params))[0].id;

  const town = (name: string, department = deptId) =>
    one(
      `INSERT INTO towns (town_id, name, department_id)
       VALUES (gen_random_uuid(), $1, $2) RETURNING town_id AS id`,
      [NAME(name), department],
    );
  const department = (name: string) =>
    one(
      `INSERT INTO departments (department_id, name)
       VALUES (gen_random_uuid(), $1) RETURNING department_id AS id`,
      [NAME(name)],
    );

  async function farm(
    over: {
      townId?: string | null;
      area?: number;
      altitude?: number;
      crops?: string[];
      ages?: (number | null)[];
    } = {},
  ): Promise<string> {
    const farmId = await one(
      `INSERT INTO farms (farm_id, name, town_id, area, altitude)
       VALUES (gen_random_uuid(), $1, $2, $3, $4) RETURNING farm_id AS id`,
      [
        NAME(`Finca ${farms.length}`),
        over.townId === undefined ? townA : over.townId,
        over.area ?? null,
        over.altitude ?? null,
      ],
    );
    farms.push(farmId);
    for (const cropId of over.crops ?? []) {
      await ds.query(
        `INSERT INTO farms_crops (farm_id, crop_id) VALUES ($1, $2)`,
        [farmId, cropId],
      );
    }
    for (const [i, age] of (over.ages ?? []).entries()) {
      const id = await one(
        `INSERT INTO farmers (id, name, document_id, age)
         VALUES (gen_random_uuid(), $1, $2, $3) RETURNING id`,
        [
          NAME(`Productor ${farmers.length}`),
          `115${RUN}${farmers.length}`,
          age,
        ],
      );
      farmers.push(id);
      await ds.query(
        `INSERT INTO farmer_farms (farmer_id, farm_id, role, is_primary, source)
         VALUES ($1, $2, 'owner', $3, 'e2e-115')`,
        [id, farmId, i === 0],
      );
    }
    return farmId;
  }

  const field = (name: string, operator: string, over: Body = {}): Body => ({
    source: 'field',
    field: name,
    operator,
    quantifier: 'any',
    ...over,
  });
  const inDept = () => field('farm.department', 'in', { catalogIds: [deptId] });
  const body = (name: string, conditions: Body[], over: Body = {}): Body => ({
    name: NAME(name),
    phase: 'preselection',
    kind: 'inclusion',
    weight: 'mandatory',
    combination: 'all',
    departmentIds: [],
    cropIds: [],
    conditions,
    ...over,
  });
  const post = (b: Body) =>
    http().post('/api/selection-criteria').set(auth()).send(b);

  async function create(name: string, conditions: Body[], over: Body = {}) {
    const res = await post(body(name, conditions, over)).expect(201);
    return res.body as Criterion;
  }

  async function cell(farmId: string, criterionId: string): Promise<Cell> {
    const res = await http()
      .get(`/api/selection-criteria/matrix/${farmId}`)
      .set(auth())
      .expect(200);
    const { rows } = res.body as { rows: { results: Record<string, Cell> }[] };
    return rows[0].results[criterionId];
  }

  /** Resultado de una condición suelta sobre una finca. */
  async function evaluate(farmId: string, condition: Body, over: Body = {}) {
    const c = await create('Evaluación', [condition], over);
    return cell(farmId, c.criterionId);
  }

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
      const email = `e2e-115-${role}@test.local`;
      await ds.query(`DELETE FROM users WHERE email = $1`, [email]);
      await ds.query(
        `INSERT INTO users (user_id, name, last_name, email, password, role_id, must_change_password)
         SELECT gen_random_uuid(), 'E2E', 'Spec115', $1, $2, role_id, false
           FROM roles WHERE name = $3`,
        [email, hash, role],
      );
      const login = await http()
        .post('/api/auth/login')
        .send({ email, password: PASSWORD })
        .expect(200);
      tokens[role] = (login.body as { accessToken: string }).accessToken;
    }

    const created = await http()
      .post('/api/api-keys')
      .set(auth('admin'))
      .send({
        name: `e2e-115 ${RUN}`,
        scopes: ['read'],
        userId: await one(
          `SELECT user_id AS id FROM users WHERE email = 'e2e-115-admin@test.local'`,
        ),
      })
      .expect(201);
    apiKey = (created.body as { key: string }).key;

    deptId = await department('Depto');
    townA = await town('Municipio A');
    townB = await town('Municipio B');
    cafe = await one(
      `SELECT crop_id AS id FROM types_of_crops WHERE name = 'Café'`,
    );
    cacao = await one(
      `SELECT crop_id AS id FROM types_of_crops WHERE name = 'Cacao'`,
    );

    // Pregunta sin respuestas, para combinar con la ficha (C11).
    optionlessInstrument = await one(
      `INSERT INTO instruments (instrument_id, name, version, publish_date, is_active, scope_level)
       VALUES (gen_random_uuid(), $1, 1, CURRENT_DATE, true, 'farm') RETURNING instrument_id AS id`,
      [NAME('Instrumento')],
    );
    const section = await one(
      `INSERT INTO sections (section_id, name, "order", instrument_id)
       VALUES (gen_random_uuid(), 'Spec115', 1, $1) RETURNING section_id AS id`,
      [optionlessInstrument],
    );
    questionId = await one(
      `INSERT INTO questions (question_id, section_id, text, type_id, is_required, "order")
       SELECT gen_random_uuid(), $1, $2, type_id, false, 1
         FROM types_of_questions WHERE name = 'yes_no' RETURNING question_id AS id`,
      [section, NAME('Pregunta')],
    );
  });

  afterAll(async () => {
    // Limpieza tolerante, pero nunca silenciosa.
    const safe = async (sql: string, params: unknown[]) => {
      try {
        await ds.query(sql, params);
      } catch (e) {
        console.warn('Limpieza e2e-115:', (e as Error).message);
      }
    };
    const like = [`Spec115 % ${RUN}`];
    for (const t of [
      'farm_criterion_override_events',
      'farm_criterion_overrides',
    ])
      await safe(`DELETE FROM ${t} WHERE farm_id = ANY($1::uuid[])`, [farms]);
    await safe(`DELETE FROM selection_criteria WHERE name LIKE $1`, like);
    await safe(`DELETE FROM questions WHERE text LIKE $1`, like);
    await safe(`DELETE FROM sections WHERE instrument_id = $1`, [
      optionlessInstrument,
    ]);
    await safe(`DELETE FROM instruments WHERE name LIKE $1`, like);
    await safe(`DELETE FROM farmer_farms WHERE farmer_id = ANY($1::uuid[])`, [
      farmers,
    ]);
    await safe(`DELETE FROM farms_crops WHERE farm_id = ANY($1::uuid[])`, [
      farms,
    ]);
    await safe(`DELETE FROM farms WHERE farm_id = ANY($1::uuid[])`, [farms]);
    await safe(`DELETE FROM farmers WHERE id = ANY($1::uuid[])`, [farmers]);
    await safe(`DELETE FROM towns WHERE name LIKE $1`, like);
    await safe(`DELETE FROM departments WHERE name LIKE $1`, like);
    await safe(`DELETE FROM data_export_logs WHERE user_email LIKE $1`, [
      'e2e-115-%',
    ]);
    await safe(`DELETE FROM users WHERE email LIKE $1`, ['e2e-115-%']);
    await app.close();
  });

  describe('C01 — catálogo de campos', () => {
    it.each(['admin', 'researcher'])('%s lo lee', async (role) => {
      const res = await http()
        .get('/api/selection-criteria/fields')
        .set(auth(role))
        .expect(200);
      const list = res.body as FieldDef[];
      expect(list.map((f) => f.field)).toEqual([
        'farm.department',
        'farm.town',
        'farm.crops',
        'farm.area',
        'farm.altitude',
        'farmer.age',
      ]);
      const towns = list[1].values ?? [];
      expect(towns.find((v) => v.id === townA)?.group).toBe(NAME('Depto'));
      expect(list[0].operators).toEqual(['in', 'not_in']);
      expect(list[0].values?.map((v) => v.id)).toContain(deptId);
      expect(list[2].values?.map((v) => v.id)).toContain(cafe);
      expect(list[3].values).toBeNull();
      expect(list[5].isSensitive).toBe(true);
    });

    it('una API key lo lee', async () => {
      await http()
        .get('/api/selection-criteria/fields')
        .set('X-API-Key', apiKey)
        .expect(200);
    });

    it('POLLSTER recibe 403', async () => {
      await http()
        .get('/api/selection-criteria/fields')
        .set(auth('pollster'))
        .expect(403);
    });
  });

  describe('C02 y C04 — definición', () => {
    it('crea una condición de campo', async () => {
      const c = await create('Definición', [inDept()]);
      expect(c.conditions[0]).toMatchObject({
        source: 'field',
        field: 'farm.department',
        catalogIds: [deptId],
        catalogValues: [{ id: deptId, name: NAME('Depto') }],
        questions: [],
      });
    });

    it('sin source se asume question', async () => {
      const c = await create('Sin fuente', [
        { questionIds: [questionId], operator: 'is_true', quantifier: 'any' },
      ]);
      expect(c.conditions[0]).toMatchObject({
        source: 'question',
        field: null,
      });
    });

    it('a nivel finca guarda any aunque llegue all', async () => {
      const c = await create('Cuantificador', [
        { ...inDept(), quantifier: 'all' },
      ]);
      expect(c.conditions[0].quantifier).toBe('any');
    });

    it('edita un criterio mixto y conserva las dos fuentes en orden', async () => {
      const question = {
        questionIds: [questionId],
        operator: 'is_true',
        quantifier: 'any',
      };
      const c = await create('Mixto', [question, inDept()]);
      const res = await http()
        .put(`/api/selection-criteria/${c.criterionId}`)
        .set(auth())
        .send({
          ...body('Mixto', [inDept(), question]),
          expectedVersion: c.version,
        })
        .expect(200);
      expect((res.body as Criterion).conditions.map((x) => x.source)).toEqual([
        'field',
        'question',
      ]);
    });

    it('[] y null equivalen a ausente y los duplicados se eliminan', async () => {
      const c = await create('Vacíos', [
        {
          ...inDept(),
          questionIds: [],
          optionIds: [],
          unitOptionIds: [],
          value: null,
          catalogIds: [deptId, deptId],
        },
        {
          questionIds: [questionId],
          operator: 'is_true',
          quantifier: 'any',
          field: null,
          catalogIds: [],
        },
      ]);
      expect(c.conditions[0].catalogIds).toEqual([deptId]);
    });

    it('editar sube definitionVersion y la revisión guarda el campo', async () => {
      const c = await create('Revisión', [inDept()]);
      const res = await http()
        .put(`/api/selection-criteria/${c.criterionId}`)
        .set(auth())
        .send({
          ...body('Revisión', [
            field('farm.town', 'in', { catalogIds: [townA] }),
          ]),
          expectedVersion: c.version,
        })
        .expect(200);
      expect((res.body as Criterion).definitionVersion).toBe(
        c.definitionVersion + 1,
      );
      const revs = await http()
        .get(`/api/selection-criteria/${c.criterionId}/revisions`)
        .set(auth())
        .expect(200);
      const [last] = revs.body as { definition: { conditions: Condition[] } }[];
      expect(last.definition.conditions[0]).toMatchObject({
        source: 'field',
        field: 'farm.town',
        catalogIds: [townA],
      });
    });
  });

  describe('C03 — validación', () => {
    // Funciones: los ids solo existen después de beforeAll.
    const invalid: [string, () => Body][] = [
      ['campo desconocido', () => field('farm.vereda', 'in')],
      ['sin campo', () => ({ source: 'field', operator: 'in' })],
      ['fuente desconocida', () => ({ ...inDept(), source: 'otra' })],
      ['operador ajeno', () => ({ ...inDept(), operator: 'gte', value: 1 })],
      ['answered no se ofrece', () => ({ ...inDept(), operator: 'answered' })],
      ['catálogo vacío', () => ({ ...inDept(), catalogIds: [] })],
      ['valor inexistente', () => ({ ...inDept(), catalogIds: [UNKNOWN] })],
      ['id de otro catálogo', () => ({ ...inDept(), catalogIds: [townA] })],
      ['número ausente', () => field('farm.area', 'gte')],
      [
        'between invertido',
        () => field('farm.area', 'between', { value: 3, valueTo: 1 }),
      ],
      [
        'campo numérico con catalogIds',
        () => field('farm.area', 'gte', { value: 1, catalogIds: [deptId] }),
      ],
      [
        'campo con preguntas',
        () => ({ ...inDept(), questionIds: [questionId] }),
      ],
      ['campo con opciones', () => ({ ...inDept(), optionIds: [UNKNOWN] })],
      ['campo con unidades', () => ({ ...inDept(), unitOptionIds: [UNKNOWN] })],
      [
        'pregunta con campo',
        () => ({
          questionIds: [questionId],
          operator: 'is_true',
          field: 'farm.area',
        }),
      ],
      [
        'pregunta con catalogIds',
        () => ({
          questionIds: [questionId],
          operator: 'is_true',
          catalogIds: [deptId],
        }),
      ],
      ['pregunta sin preguntas', () => ({ operator: 'is_true' })],
    ];
    it('control: la condición base sí es válida', async () => {
      await create('Control', [inDept()]);
    });

    // El mensaje no puede ser el de la lista blanca («should not exist»): así
    // ningún caso pasa solo porque el DTO aún no conoce el campo.
    it.each(invalid)('400: %s', async (_name, condition) => {
      const res = await post(body('Inválido', [condition()])).expect(400);
      expect(JSON.stringify(res.body)).not.toContain('should not exist');
    });
  });

  describe('C05–C08 y C10 — evaluación', () => {
    it('C05 y C10: departamento por el municipio, con el valor legible', async () => {
      const r = await evaluate(await farm(), inDept());
      expect(r.auto).toBe('cumple');
      expect(r.conditions[0].units).toEqual([
        expect.objectContaining({
          unitType: 'farm',
          source: 'record',
          surveyId: null,
          value: NAME('Depto'),
        }),
      ]);
    });

    it('C05: sin municipio → sin información', async () => {
      const f = await farm({ townId: null });
      expect((await evaluate(f, inDept())).auto).toBe('sin_informacion');
    });

    it('C05: municipio', async () => {
      const inA = field('farm.town', 'in', { catalogIds: [townA] });
      expect((await evaluate(await farm(), inA)).auto).toBe('cumple');
      const other = await farm({ townId: townB });
      expect((await evaluate(other, inA)).auto).toBe('no_cumple');
    });

    const crops = (operator: string, ids: string[]) =>
      field('farm.crops', operator, { catalogIds: ids });

    it('C06: cultivos activos, con el valor legible', async () => {
      const f = await farm({ crops: [cafe, cacao] });
      const r = await evaluate(f, crops('includes_all', [cafe, cacao]));
      expect(r.auto).toBe('cumple');
      expect(r.conditions[0].units).toHaveLength(1);
      expect(r.conditions[0].units[0].value).toMatch(/Cacao.*Café/);
    });

    it('C06: un cultivo archivado no cuenta', async () => {
      const f = await farm({ crops: [cafe, cacao] });
      await ds.query(
        `UPDATE farms_crops SET archived_at = now() WHERE farm_id = $1 AND crop_id = $2`,
        [f, cacao],
      );
      expect((await evaluate(f, crops('includes_any', [cacao]))).auto).toBe(
        'no_cumple',
      );
    });

    it('C06: el ámbito del criterio no recorta la lista', async () => {
      const f = await farm({ crops: [cafe, cacao] });
      const r = await evaluate(f, crops('includes_any', [cacao]), {
        cropIds: [cafe],
      });
      expect(r.auto).toBe('cumple');
    });

    it('C07: área y altitud', async () => {
      const f = await farm({ area: 2.5, altitude: 0 });
      const area = field('farm.area', 'gte', { value: 1 });
      const r = await evaluate(f, area);
      expect(r.auto).toBe('cumple');
      expect(r.conditions[0].units[0].value).toBe('2.5 ha');
      const low = await evaluate(
        f,
        field('farm.altitude', 'lte', { value: 10 }),
      );
      expect(low.auto).toBe('cumple');
      expect(low.conditions[0].units[0].value).toBe('0 m s. n. m.');
      expect((await evaluate(await farm(), area)).auto).toBe('sin_informacion');
    });

    it('C08: edad por productor, con cuantificador', async () => {
      const f = await farm({ ages: [30, 70] });
      const age = (quantifier: string) =>
        field('farmer.age', 'lte', { value: 60, quantifier });
      const any = await evaluate(f, age('any'));
      expect(any.auto).toBe('cumple');
      expect(any.conditions[0].units.map((u) => u.unitType)).toEqual([
        'farmer',
        'farmer',
      ]);
      expect((await evaluate(f, age('all'))).auto).toBe('no_cumple');
    });

    it('C08: sin productores → no aplica', async () => {
      const r = await evaluate(
        await farm(),
        field('farmer.age', 'lte', { value: 60 }),
      );
      expect(r.auto).toBe('no_aplica');
    });

    it('C09: un criterio mixto con edad es sensible y con API key no trae unidades', async () => {
      const f = await farm({ ages: [30] });
      const c = await create('Edad mixta', [
        inDept(),
        field('farmer.age', 'lte', { value: 60 }),
      ]);
      expect(c.isSensitive).toBe(true);
      const session = await cell(f, c.criterionId);
      expect(session.conditions[1].units[0].value).toBe('30 años');
      for (const path of ['', `/${f}`]) {
        const res = await http()
          .get(`/api/selection-criteria/matrix${path}`)
          .set('X-API-Key', apiKey)
          .expect(200);
        const { rows } = res.body as {
          rows: { farmId: string; results: Record<string, Cell> }[];
        };
        const row = rows.find((r) => r.farmId === f);
        const { conditions } = row!.results[c.criterionId];
        expect(conditions.map((x) => x.units)).toEqual([[], []]);
      }
    });

    it('C09: con edad, el criterio es sensible; sin ella, no', async () => {
      const c = await create('Edad', [
        field('farmer.age', 'lte', { value: 60 }),
      ]);
      expect(c.isSensitive).toBe(true);
      expect((await create('Sin edad', [inDept()])).isSensitive).toBe(false);
    });
  });

  describe('C11 — combinación con preguntas', () => {
    // La ficha cumple y la pregunta no tiene respuesta.
    it.each([
      ['all', 'parcial'],
      ['any', 'cumple'],
      ['any_known', 'cumple'],
      ['fallback', 'cumple'],
    ])('%s → %s', async (combination, expected) => {
      const c = await create(
        `Mixto ${combination}`,
        [
          { questionIds: [questionId], operator: 'is_true', quantifier: 'any' },
          inDept(),
        ],
        { combination },
      );
      expect((await cell(await farm(), c.criterionId)).auto).toBe(expected);
    });
  });

  describe('C12 — cambios en la ficha', () => {
    it('cambia el automático y deja el ajuste desactualizado', async () => {
      const f = await farm();
      const c = await create('Ficha', [
        field('farm.town', 'in', { catalogIds: [townA] }),
      ]);
      await http()
        .put(`/api/selection-criteria/${c.criterionId}/overrides/${f}`)
        .set(auth())
        .send({ status: 'cumple', reason: 'Visita', expectedVersion: 0 })
        .expect(200);
      await ds.query(`UPDATE farms SET town_id = $2 WHERE farm_id = $1`, [
        f,
        townB,
      ]);
      const r = await cell(f, c.criterionId);
      expect(r.auto).toBe('no_cumple');
      expect(r.override).toMatchObject({ status: 'cumple', stale: true });
    });
  });

  describe('C13 — valores del catálogo', () => {
    it('409 al borrar un departamento o municipio usado', async () => {
      const dept = await department('Usado');
      const used = await town('Usado', dept);
      await create('Guarda', [
        field('farm.department', 'in', { catalogIds: [dept] }),
        field('farm.town', 'in', { catalogIds: [used] }),
      ]);
      for (const path of [`towns/${used}`, `departments/${dept}`]) {
        const res = await http()
          .delete(`/api/${path}`)
          .set(auth('admin'))
          .expect(409);
        expect(JSON.stringify(res.body)).toContain(NAME('Guarda'));
      }
    });

    it('un valor inexistente se ignora con aviso; sin ninguno → sin información', async () => {
      const gone = await town('Borrado');
      const inTowns = (catalogIds: string[], operator = 'in') =>
        field('farm.town', operator, { catalogIds });
      const some = await create('Queda uno', [inTowns([townA, gone])]);
      const none = await create('Ninguno', [inTowns([gone], 'not_in')]);
      await ds.query(`DELETE FROM towns WHERE town_id = $1`, [gone]);
      const f = await farm();
      const empty = await cell(f, none.criterionId);
      expect(empty.conditions[0].warnings).toContain('valor_inexistente');
      expect(empty.conditions[0].units[0]).toMatchObject({
        result: 'sin_informacion',
        value: NAME('Municipio A'),
      });
      const r = await cell(f, some.criterionId);
      expect(r.auto).toBe('cumple');
      expect(r.conditions[0].warnings).toContain('valor_inexistente');
      expect((await cell(f, none.criterionId)).auto).toBe('sin_informacion');
    });

    it('409 también si el criterio está archivado o lo usa en su ámbito', async () => {
      const archived = await town('Archivado');
      const c = await create('Archivado', [
        field('farm.town', 'in', { catalogIds: [archived] }),
      ]);
      await http()
        .post(`/api/selection-criteria/${c.criterionId}/archive`)
        .set(auth())
        .expect((r) => expect(r.status).toBeLessThan(300));
      const scope = await department('Ámbito');
      await create('Ámbito', [inDept()], { departmentIds: [scope] });
      for (const path of [`towns/${archived}`, `departments/${scope}`]) {
        await http().delete(`/api/${path}`).set(auth('admin')).expect(409);
      }
    });

    it('400 al editar si no queda ningún valor', async () => {
      const gone = await town('Único');
      const conditions = [field('farm.town', 'in', { catalogIds: [gone] })];
      const c = await create('Único', conditions);
      await ds.query(`DELETE FROM towns WHERE town_id = $1`, [gone]);
      const res = await http()
        .put(`/api/selection-criteria/${c.criterionId}`)
        .set(auth())
        .send({ ...body('Único', conditions), expectedVersion: c.version })
        .expect(400);
      expect(JSON.stringify(res.body)).toContain('al menos un valor');
    });

    it('editar descarta un valor que dejó de existir', async () => {
      const gone = await town('Descartado');
      const conditions = [
        field('farm.town', 'in', { catalogIds: [townA, gone] }),
      ];
      const c = await create('Descarte', conditions);
      await ds.query(`DELETE FROM towns WHERE town_id = $1`, [gone]);
      const res = await http()
        .put(`/api/selection-criteria/${c.criterionId}`)
        .set(auth())
        .send({ ...body('Descarte', conditions), expectedVersion: c.version })
        .expect(200);
      expect((res.body as Criterion).conditions[0].catalogIds).toEqual([townA]);
    });
  });

  describe('C14 — Excel', () => {
    it('la hoja Preguntas lista la condición de campo', async () => {
      const f = await farm();
      await create('Excel', [
        inDept(),
        field('farmer.age', 'lte', { value: 60 }),
      ]);
      const res = await http()
        .post('/api/selection-criteria/export')
        .set(auth())
        .send({ farmIds: [f], filters: {} })
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (d: Buffer) => chunks.push(d));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(201);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(res.body as ArrayBuffer);
      const rows: string[] = [];
      wb.getWorksheet('Preguntas')?.eachRow((r) =>
        rows.push(JSON.stringify(r.values)),
      );
      const all = rows.filter((r) => r.includes(NAME('Excel')));
      expect(all.join()).toContain('Ficha del productor');
      const row = all.find((r) => r.includes('Ficha de la finca'));
      expect(row).toContain('Ficha de la finca');
      expect(row).toContain('Departamento');
      expect(row).toContain(NAME('Depto'));
    });
  });

  describe('C17 — migración', () => {
    it('el CHECK exige campo si y solo si la fuente es la ficha', async () => {
      const qr = ds.createQueryRunner();
      const c = await create('Check', [
        { questionIds: [questionId], operator: 'is_true', quantifier: 'any' },
      ]);
      for (const set of [
        `field = 'farm.area'`,
        `source = 'field'`,
        `source = 'otra'`,
      ]) {
        await qr.startTransaction();
        try {
          await expect(
            qr.query(
              `UPDATE selection_criterion_conditions SET ${set} WHERE criterion_id = $1`,
              [c.criterionId],
            ),
          ).rejects.toThrow(/check constraint/);
        } finally {
          await qr.rollbackTransaction();
        }
      }
      await qr.release();
    });

    it('down() aborta si hay condiciones de campo, también archivadas', async () => {
      const c = await create('Down', [inDept()]);
      await http()
        .post(`/api/selection-criteria/${c.criterionId}/archive`)
        .set(auth())
        .expect((r) => expect(r.status).toBeLessThan(300));
      const path =
        '../src/migrations/1789400000000-Spec115RecordFieldConditions';
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const exported = require(path) as Record<
        string,
        new () => { down(qr: QueryRunner): Promise<void> }
      >;
      const Migration = exported.Spec115RecordFieldConditions1789400000000;
      const qr = ds.createQueryRunner();
      await qr.startTransaction();
      try {
        await qr.query(
          `DELETE FROM selection_criteria WHERE name LIKE $1 AND criterion_id <> $2`,
          [`Spec115 % ${RUN}`, c.criterionId],
        );
        await expect(new Migration().down(qr)).rejects.toThrow(/Spec 115/);
      } finally {
        await qr.rollbackTransaction();
        await qr.release();
      }
    });
  });

  describe('C18 — rendimiento', () => {
    it('la matriz responde en menos de 1 s (mediana de tres)', async () => {
      const load = () =>
        http().get('/api/selection-criteria/matrix').set(auth()).expect(200);
      await load(); // calienta la conexión
      const times: number[] = [];
      for (let i = 0; i < 3; i++) {
        const start = Date.now();
        await load();
        times.push(Date.now() - start);
      }
      expect(times.sort((x, y) => x - y)[1]).toBeLessThan(1000);
    });
  });
});
