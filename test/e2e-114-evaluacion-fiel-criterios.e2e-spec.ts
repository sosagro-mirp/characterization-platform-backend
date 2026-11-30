/**
 * Spec 114 — evaluación de criterios fiel a las respuestas (API y matriz).
 * `spec/114_evaluacion_fiel_criterios.md`. NACEN EN ROJO, salvo los casos que
 * protegen lo existente (C14, C18 y parte de C08/C09).
 *
 * Criterios cubiertos: C02, C06–C10, C13, C14, C17, C18, C21 y C22.
 *
 * ENTORNO: SOLO desarrollo (Neon `sosagro-dev`), NUNCA producción. Correr con
 * `--runInBand` (C18). Todo lleva prefijo `Spec114 … ${RUN}` / `e2e-114` y se
 * elimina en `afterAll` por SQL. Cada caso de evaluación usa su propia finca,
 * para que las encuestas de uno no entren en la visita de otro.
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
const EMAIL = 'e2e-114-researcher@test.local';
const RUN = Date.now().toString().slice(-6);
const NAME = (s: string) => `Spec114 ${s} ${RUN}`;

interface Cell {
  auto: string;
  override: { status: string; stale: boolean } | null;
  conditions: {
    result: string;
    warnings: string[];
    units: {
      surveyId: string | null;
      value: string | null;
      sameVisit?: boolean;
    }[];
  }[];
}
interface Criterion {
  criterionId: string;
  version: number;
  definitionVersion: number;
  combination: string;
}
type Value = { bool?: boolean; num?: number; optionId?: string };

describe('Spec 114 — evaluación fiel (e2e)', () => {
  let app: INestApplication<App>;
  let ds: DataSource;
  let token: string;
  let qA: string; // sí/no, instrumento A (finca)
  let qB: string; // sí/no, instrumento B (finca)
  let qArea: string; // numeric_with_unit, instrumento A
  let qCrop: string; // sí/no, instrumento de cultivo
  let optHa: string;
  let optM2: string;
  let instA: string;
  let instB: string;
  let instCrop: string;
  let townId: string;
  let cropId: string;
  let kAny: string;
  let kArea: string;
  let kCrop: string;
  const farms: string[] = [];
  const farmers: string[] = [];
  const instruments: string[] = [];

  const http = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${token}` });

  async function one(sql: string, params: unknown[]): Promise<string> {
    const rows = await ds.query<{ id: string }[]>(sql, params);
    return rows[0].id;
  }

  async function addFarmer(farmId: string, primary = false): Promise<string> {
    const n = farmers.length;
    const id = await one(
      `INSERT INTO farmers (id, name, document_id) VALUES (gen_random_uuid(), $1, $2)
       RETURNING id`,
      [NAME(`Productor ${n}`), `114${RUN}${n}`],
    );
    farmers.push(id);
    await ds.query(
      `INSERT INTO farmer_farms (farmer_id, farm_id, role, is_primary, source)
       VALUES ($1, $2, 'owner', $3, 'e2e-114')`,
      [id, farmId, primary],
    );
    return id;
  }

  async function instrument(name: string, scope: string) {
    const id = await one(
      `INSERT INTO instruments (instrument_id, name, version, publish_date, is_active, scope_level)
       VALUES (gen_random_uuid(), $1, 1, CURRENT_DATE, true, $2) RETURNING instrument_id AS id`,
      [NAME(name), scope],
    );
    instruments.push(id);
    const section = await one(
      `INSERT INTO sections (section_id, name, "order", instrument_id)
       VALUES (gen_random_uuid(), 'Spec114', 1, $1) RETURNING section_id AS id`,
      [id],
    );
    return { id, section };
  }

  const question = (section: string, type: string) =>
    one(
      `INSERT INTO questions (question_id, section_id, text, type_id, is_required, "order")
       SELECT gen_random_uuid(), $1, $2, type_id, false, 1
         FROM types_of_questions WHERE name = $3 RETURNING question_id AS id`,
      [section, NAME(type), type],
    );

  const option = (questionId: string, text: string) =>
    one(
      `INSERT INTO options_question (option_id, question_id, text)
       VALUES (gen_random_uuid(), $1, $2) RETURNING option_id AS id`,
      [questionId, text],
    );

  /** Finca con un productor propio. */
  async function farm(): Promise<{ farmId: string; farmerId: string }> {
    const n = farms.length;
    const farmId = await one(
      `INSERT INTO farms (farm_id, name, town_id) VALUES (gen_random_uuid(), $1, $2)
       RETURNING farm_id AS id`,
      [NAME(`Finca ${n}`), townId],
    );
    farms.push(farmId);
    const farmerId = await addFarmer(farmId, true);
    return { farmId, farmerId };
  }

  /** Encuesta de campo creada `minutesAgo` antes de una hora fija pasada. */
  async function survey(
    f: { farmId: string | null; farmerId: string; farmCropId?: string },
    instrumentId: string,
    minutesAgo: number,
    answers: Record<string, Value> = {},
    sincronized = true,
  ): Promise<string> {
    const id = await one(
      `INSERT INTO surveys (survey_id, sincronized, origin, farm_id, farm_crop_id, farmer_id, created_at)
       VALUES (gen_random_uuid(), $1, 'field', $2, $3, $4,
               TIMESTAMP '2026-11-01 15:00:00' - make_interval(mins => $5::int))
       RETURNING survey_id AS id`,
      [sincronized, f.farmId, f.farmCropId ?? null, f.farmerId, minutesAgo],
    );
    await ds.query(
      `INSERT INTO surveys_instruments (survey_id, instrument_id) VALUES ($1, $2)`,
      [id, instrumentId],
    );
    for (const [questionId, v] of Object.entries(answers)) {
      await ds.query(
        `INSERT INTO responses (response_id, survey_id, question_id, boolean_value, numeric_value, option_id)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)`,
        [id, questionId, v.bool ?? null, v.num ?? null, v.optionId ?? null],
      );
    }
    return id;
  }

  const body = (name: string, over: Record<string, unknown> = {}) => ({
    name: NAME(name),
    phase: 'preselection',
    kind: 'inclusion',
    weight: 'mandatory',
    combination: 'any',
    departmentIds: [],
    cropIds: [],
    conditions: [
      { questionIds: [qA, qB], operator: 'is_true', quantifier: 'any' },
    ],
    ...over,
  });

  async function create(name: string, over: Record<string, unknown> = {}) {
    const res = await http()
      .post('/api/selection-criteria')
      .set(auth())
      .send(body(name, over))
      .expect(201);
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
    await ds.query(`DELETE FROM users WHERE email = $1`, [EMAIL]);
    await ds.query(
      `INSERT INTO users (user_id, name, last_name, email, password, role_id, must_change_password)
       SELECT gen_random_uuid(), 'E2E', 'Spec114', $1, $2, role_id, false
         FROM roles WHERE name = 'researcher'`,
      [EMAIL, hash],
    );
    const login = await http()
      .post('/api/auth/login')
      .send({ email: EMAIL, password: PASSWORD })
      .expect(200);
    token = (login.body as { accessToken: string }).accessToken;

    townId = await one(
      `SELECT town_id AS id FROM towns ORDER BY name LIMIT 1`,
      [],
    );
    cropId = await one(
      `SELECT crop_id AS id FROM types_of_crops ORDER BY name LIMIT 1`,
      [],
    );
    const a = await instrument('A', 'farm');
    const b = await instrument('B', 'farm');
    const c = await instrument('Cultivo', 'farm_crop');
    instA = a.id;
    instB = b.id;
    instCrop = c.id;
    qA = await question(a.section, 'yes_no');
    qB = await question(b.section, 'yes_no');
    qCrop = await question(c.section, 'yes_no');
    qArea = await question(a.section, 'numeric_with_unit');
    optHa = await option(qArea, 'hectárea (ha)');
    optM2 = await option(qArea, 'metro cuadrado (m²)');

    kAny = (await create('Visita')).criterionId;
    kArea = (
      await create('Área', {
        conditions: [
          {
            questionIds: [qArea],
            operator: 'gte',
            value: 1,
            unitOptionIds: [optHa],
            quantifier: 'any',
          },
        ],
      })
    ).criterionId;
    kCrop = (
      await create('Cultivo', {
        conditions: [
          { questionIds: [qCrop], operator: 'is_true', quantifier: 'any' },
        ],
      })
    ).criterionId;
  });

  afterAll(async () => {
    // Limpieza tolerante, pero nunca silenciosa.
    const safe = async (sql: string, params: unknown[]) => {
      try {
        await ds.query(sql, params);
      } catch (e) {
        console.warn('Limpieza e2e-114:', (e as Error).message);
      }
    };
    for (const t of [
      'farm_criterion_override_events',
      'farm_criterion_overrides',
    ])
      await safe(`DELETE FROM ${t} WHERE farm_id = ANY($1::uuid[])`, [farms]);
    const like = [`Spec114 % ${RUN}`];
    await safe(`DELETE FROM selection_criteria WHERE name LIKE $1`, like);
    const ofRun = `(SELECT survey_id FROM surveys WHERE farmer_id = ANY($1::uuid[]))`;
    await safe(`DELETE FROM responses WHERE survey_id IN ${ofRun}`, [farmers]);
    await safe(`DELETE FROM surveys_instruments WHERE survey_id IN ${ofRun}`, [
      farmers,
    ]);
    await safe(`DELETE FROM surveys WHERE farmer_id = ANY($1::uuid[])`, [
      farmers,
    ]);
    const sections = `(SELECT section_id FROM sections WHERE instrument_id = ANY($1::uuid[]))`;
    await safe(`DELETE FROM questions WHERE section_id IN ${sections}`, [
      instruments,
    ]);
    await safe(`DELETE FROM sections WHERE instrument_id = ANY($1::uuid[])`, [
      instruments,
    ]);
    await safe(
      `DELETE FROM instruments WHERE instrument_id = ANY($1::uuid[])`,
      [instruments],
    );
    await safe(`DELETE FROM farmer_farms WHERE farmer_id = ANY($1::uuid[])`, [
      farmers,
    ]);
    await safe(`DELETE FROM farms_crops WHERE farm_id = ANY($1::uuid[])`, [
      farms,
    ]);
    await safe(`DELETE FROM farms WHERE farm_id = ANY($1::uuid[])`, [farms]);
    await safe(`DELETE FROM farmers WHERE id = ANY($1::uuid[])`, [farmers]);
    await safe(`DELETE FROM users WHERE email = $1`, [EMAIL]);
    await app.close();
  });

  describe('C07–C09 — misma visita', () => {
    it('C07: usa el otro formulario de la visita si el más reciente no respondió', async () => {
      const f = await farm();
      const used = await survey(f, instA, 1, { [qA]: { bool: false } });
      await survey(f, instB, 0, { [qArea]: { num: 1 } }); // contable, sin qB
      const r = await cell(f.farmId, kAny);
      expect(r.auto).toBe('no_cumple');
      expect(r.conditions[0].units[0].surveyId).toBe(used);
      expect(r.conditions[0].warnings).toContain('misma_visita');
    });

    it('C08: a más de 2 horas no se recurre', async () => {
      const f = await farm();
      await survey(f, instA, 121, { [qA]: { bool: true } });
      await survey(f, instB, 0, { [qArea]: { num: 1 } });
      const r = await cell(f.farmId, kAny);
      expect(r.auto).toBe('sin_informacion');
      expect(r.conditions[0].warnings).not.toContain('misma_visita');
    });

    it('C09: un No en la más reciente no se reemplaza por un Sí anterior', async () => {
      const f = await farm();
      await survey(f, instA, 1, { [qA]: { bool: true } });
      await survey(f, instB, 0, { [qB]: { bool: false } });
      expect((await cell(f.farmId, kAny)).auto).toBe('no_cumple');
    });

    it('C09: no entran encuestas no contables ni de otra finca', async () => {
      const f = await farm();
      const other = await farm();
      await survey(other, instA, 1, { [qA]: { bool: true } });
      await survey(f, instA, 1, { [qA]: { bool: true } }, false);
      await survey(f, instB, 0, { [qArea]: { num: 1 } });
      expect((await cell(f.farmId, kAny)).auto).toBe('sin_informacion');
    });
  });

  describe('C22 — equivalentes dentro de una encuesta', () => {
    it('una fila vacía de la primera no tapa el No de la segunda', async () => {
      const f = await farm();
      await survey(f, instA, 1, { [qA]: { bool: true } });
      const id = await survey(f, instA, 0, { [qA]: {}, [qB]: { bool: false } });
      const r = await cell(f.farmId, kAny);
      expect(r.auto).toBe('no_cumple');
      expect(r.conditions[0].units[0].surveyId).toBe(id);
    });
  });

  describe('C14 — misma visita en productor y cultivo', () => {
    it('farmer: cada productor usa su propia visita', async () => {
      const inst = await instrument('Productor', 'farmer');
      const q1 = await question(inst.section, 'yes_no');
      const c = await create('Productor', {
        conditions: [
          { questionIds: [q1], operator: 'is_true', quantifier: 'any' },
        ],
      });
      const f = await farm();
      const second = { ...f, farmerId: await addFarmer(f.farmId) };
      await survey(f, inst.id, 1, { [q1]: { bool: false } });
      await survey(f, inst.id, 0, { [qArea]: { num: 1 } });
      await survey(second, inst.id, 0, { [qArea]: { num: 1 } });
      const { units, warnings } = (await cell(f.farmId, c.criterionId))
        .conditions[0];
      expect(warnings).toContain('misma_visita');
      expect(units.map((u) => u.value).sort()).toEqual(['No', null]);
      expect(units.filter((u) => u.sameVisit)).toHaveLength(1);
    });

    it.each([true, false])(
      'farm_crop: inferido se calcula sobre la encuesta usada (inferida = %s)',
      async (inferred) => {
        const f = await farm();
        const farmCropId = await one(
          `INSERT INTO farms_crops (farm_id, crop_id) VALUES ($1, $2)
           RETURNING farm_crop_id AS id`,
          [f.farmId, cropId],
        );
        const direct = { ...f, farmCropId };
        const [used, anchor] = inferred ? [f, direct] : [direct, f];
        await survey(used, instCrop, 1, { [qCrop]: { bool: true } });
        await survey(anchor, instCrop, 0, { [qArea]: { num: 1 } });
        const r = await cell(f.farmId, kCrop);
        expect(r.auto).toBe('cumple');
        expect(r.conditions[0].warnings).toContain('misma_visita');
        expect(r.conditions[0].warnings.includes('inferido')).toBe(inferred);
      },
    );

    it('farm_crop: no se cruza la encuesta de otro cultivo', async () => {
      const f = await farm();
      const crops = await ds.query<{ id: string }[]>(
        `INSERT INTO farms_crops (farm_id, crop_id)
         SELECT $1, crop_id FROM types_of_crops ORDER BY name LIMIT 2
         RETURNING farm_crop_id AS id`,
        [f.farmId],
      );
      const of = (i: number) => ({ ...f, farmCropId: crops[i].id });
      await survey(of(0), instCrop, 1, { [qCrop]: { bool: true } });
      await survey(of(1), instCrop, 0, { [qArea]: { num: 1 } });
      const { units } = (await cell(f.farmId, kCrop)).conditions[0];
      expect(units.map((u) => u.value).sort()).toEqual(['Sí', null]);
    });
  });

  describe('C21 — ajuste manual', () => {
    it('se conserva y sale desactualizado al cambiar el automático', async () => {
      const f = await farm();
      const c = await create('Ajuste');
      await survey(f, instB, 0, { [qArea]: { num: 1 } });
      await http()
        .put(`/api/selection-criteria/${c.criterionId}/overrides/${f.farmId}`)
        .set(auth())
        .send({ status: 'cumple', reason: 'Visita', expectedVersion: 0 })
        .expect(200);
      await survey(f, instA, 1, { [qA]: { bool: false } });
      const r = await cell(f.farmId, c.criterionId);
      expect(r.auto).toBe('no_cumple');
      expect(r.override).toMatchObject({ status: 'cumple', stale: true });
    });
  });

  describe('C10 y C13 — unidades', () => {
    it('convierte m² y muestra el valor tal como se respondió', async () => {
      const f = await farm();
      await survey(f, instA, 0, { [qArea]: { num: 10_000, optionId: optM2 } });
      const r = await cell(f.farmId, kArea);
      expect(r.auto).toBe('cumple');
      expect(r.conditions[0].warnings).toContain('unidad_convertida');
      expect(r.conditions[0].units[0].value).toBe('10000 metro cuadrado (m²)');
    });
  });

  describe('C14 — farm_crop: directa o inferida, la más reciente', () => {
    async function cropFarm() {
      const f = await farm();
      const farmCropId = await one(
        `INSERT INTO farms_crops (farm_id, crop_id) VALUES ($1, $2)
         RETURNING farm_crop_id AS id`,
        [f.farmId, cropId],
      );
      return { f, direct: { ...f, farmCropId } };
    }

    it('gana la inferida si es más reciente', async () => {
      const { f, direct } = await cropFarm();
      await survey(direct, instCrop, 600, { [qCrop]: { bool: true } });
      const newer = await survey(f, instCrop, 0, { [qCrop]: { bool: false } });
      const r = await cell(f.farmId, kCrop);
      expect(r.auto).toBe('no_cumple');
      expect(r.conditions[0].units[0].surveyId).toBe(newer);
      expect(r.conditions[0].warnings).toContain('inferido');
    });

    it('gana la directa si es más reciente', async () => {
      const { f, direct } = await cropFarm();
      await survey(f, instCrop, 600, { [qCrop]: { bool: false } });
      await survey(direct, instCrop, 0, { [qCrop]: { bool: true } });
      const r = await cell(f.farmId, kCrop);
      expect(r.auto).toBe('cumple');
      expect(r.conditions[0].warnings).not.toContain('inferido');
    });
  });

  describe('C18 — rendimiento', () => {
    it('la matriz responde en menos de 1 s', async () => {
      const load = () =>
        http().get('/api/selection-criteria/matrix').set(auth()).expect(200);
      await load(); // calienta la conexión
      const times: number[] = [];
      for (let i = 0; i < 3; i++) {
        const start = Date.now();
        await load();
        times.push(Date.now() - start);
      }
      // Mediana, como e2e-113: contra Neon hay picos aislados.
      expect(times.sort((x, y) => x - y)[1]).toBeLessThan(1000);
    });
  });

  describe('C06 — modos nuevos en la API', () => {
    it.each(['any_known', 'fallback'])('crea con %s', async (combination) => {
      const c = await create(`Modo ${combination}`, { combination });
      expect(c.combination).toBe(combination);
    });

    it('editar el modo sube definitionVersion y queda en la revisión', async () => {
      const c = await create('Edición');
      const res = await http()
        .put(`/api/selection-criteria/${c.criterionId}`)
        .set(auth())
        .send({
          ...body('Edición', { combination: 'any_known' }),
          expectedVersion: c.version,
        })
        .expect(200);
      expect((res.body as Criterion).definitionVersion).toBe(
        c.definitionVersion + 1,
      );
      const revisions = await http()
        .get(`/api/selection-criteria/${c.criterionId}/revisions`)
        .set(auth())
        .expect(200);
      const list = revisions.body as {
        version: number;
        definition: { combination: string };
      }[];
      const last = list.find((r) => r.version === c.version + 1);
      expect(last?.definition.combination).toBe('any_known');
    });

    it('un modo inválido recibe 400', async () => {
      await http()
        .post('/api/selection-criteria')
        .set(auth())
        .send(body('Inválido', { combination: 'some' }))
        .expect(400);
    });

    it('any_known de extremo a extremo: un No y un sin dato → no cumple', async () => {
      const f = await farm();
      await survey(f, instA, 0, { [qA]: { bool: false } });
      const c = await create('Extremo', {
        combination: 'any_known',
        conditions: [qA, qB].map((q) => ({
          questionIds: [q],
          operator: 'is_true',
          quantifier: 'any',
        })),
      });
      expect((await cell(f.farmId, c.criterionId)).auto).toBe('no_cumple');
    });
  });

  describe('C02 — fallback por API', () => {
    it('invertir las condiciones cambia el resultado', async () => {
      const f = await farm();
      await survey(f, instA, 0, {
        [qA]: { bool: false },
        [qB]: { bool: true },
      });
      const conditions = [qA, qB].map((q) => ({
        questionIds: [q],
        operator: 'is_true',
        quantifier: 'any',
      }));
      const mode = { combination: 'fallback' };
      const c = await create('Orden', { ...mode, conditions });
      // qB se lee de instB: la misma encuesta se asocia a los dos instrumentos.
      await ds.query(
        `INSERT INTO surveys_instruments (survey_id, instrument_id)
         SELECT survey_id, $2 FROM surveys WHERE farm_id = $1`,
        [f.farmId, instB],
      );
      expect((await cell(f.farmId, c.criterionId)).auto).toBe('no_cumple');
      await http()
        .put(`/api/selection-criteria/${c.criterionId}`)
        .set(auth())
        .send({
          ...body('Orden', { ...mode, conditions: [...conditions].reverse() }),
          expectedVersion: c.version,
        })
        .expect(200);
      expect((await cell(f.farmId, c.criterionId)).auto).toBe('cumple');
    });
  });

  describe('C17 — migración', () => {
    it('el CHECK admite los modos nuevos', async () => {
      const [row] = await ds.query<{ def: string }[]>(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conname = 'CHK_selection_criteria_combination'`,
      );
      expect(row.def).toContain('any_known');
      expect(row.def).toContain('fallback');
    });

    it('down() aborta si hay criterios con modos nuevos', async () => {
      await create('Down', { combination: 'fallback' });
      const path = '../src/migrations/1789300000000-Spec114CombinationModes';
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const exported = require(path) as Record<
        string,
        new () => { down(qr: QueryRunner): Promise<void> }
      >;
      const Migration = exported.Spec114CombinationModes1789300000000;
      const qr = ds.createQueryRunner();
      await qr.startTransaction();
      try {
        // El mensaje propio, no la violación del CHECK de Postgres.
        await expect(new Migration().down(qr)).rejects.toThrow(/Spec 114/);
      } finally {
        await qr.rollbackTransaction();
        await qr.release();
      }
    });
  });
});
