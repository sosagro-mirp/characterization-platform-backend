/**
 * Spec 120 — Dashboard público: C14 como categoría normal y endpoints
 * conservados. `spec/120_dashboard_publico_bloques_fijos_y_tooltips.md`
 * (raíz del ecosistema). Criterios cubiertos: C4 y C11; el resto vive en
 * `frontend/lib/dashboard/e2e-120-dashboardPublico.test.ts`.
 *
 * NACE EN ROJO (test-first): hoy `listCategories` lista C14 aunque no tenga
 * gráficos, y Swagger no marca como obsoletos `digital-demand` ni `kpis`. Los
 * casos marcados «regresión» ya deben pasar.
 *
 * C14 tiene gráficos reales, así que sus estados se montan dentro de una
 * transacción que SIEMPRE se revierte: se consulta el servicio con el
 * repositorio de esa transacción y no queda ningún cambio, aunque un caso falle.
 *
 * ENTORNO: SOLO desarrollo (Neon `sosagro-dev`), NUNCA producción. El
 * `beforeAll` se niega a conectar si `looksLikeProduction` no reconoce el host:
 * hay que declararlo en `SYNC_DEV_DATABASE_HOSTS` (falla cerrada).
 */

import 'dotenv/config';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getOptionsToken } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, EntityManager } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DashboardChartsService } from '../src/dashboard/dashboard-charts.service';
import {
  DashboardServingService,
  PRIVATE_AUDIENCES,
  PUBLIC_AUDIENCES,
} from '../src/dashboard/dashboard-serving.service';
import { DashboardController } from '../src/dashboard/dashboard.controller';
import { DashboardService } from '../src/dashboard/dashboard.service';
import { DashboardCategory } from '../src/dashboard/entities/dashboard-category.entity';
import { DashboardChartSource } from '../src/dashboard/entities/dashboard-chart-source.entity';
import {
  DashboardAudience,
  DashboardChart,
} from '../src/dashboard/entities/dashboard-chart.entity';
import { looksLikeProduction } from '../src/database/instrument-sync/target-guard';

jest.setTimeout(180_000);

const C14 = 'C14';

interface ServedCategory {
  code: string;
  name: string;
}

/** Estado de un gráfico de prueba de C14 dentro de la transacción. */
type ChartState = Pick<DashboardChart, 'audience' | 'status' | 'archivedAt'>;

describe('Spec 120 — dashboard público (e2e)', () => {
  let app: INestApplication<App> | undefined;
  let ds: DataSource;

  const http = () => request(app!.getHttpServer());

  beforeAll(async () => {
    const url = process.env.DATABASE_URL;
    if (!url || looksLikeProduction(url)) {
      throw new Error(
        'e2e-120 solo corre contra desarrollo: revise DATABASE_URL y declare su host en SYNC_DEV_DATABASE_HOSTS.',
      );
    }

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(getOptionsToken())
      .useValue([{ ttl: 60_000, limit: 100_000 }])
      .compile();

    app = moduleFixture.createNestApplication<INestApplication<App>>();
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
  });

  afterAll(async () => {
    await app?.close();
  });

  async function codesFor(
    manager: EntityManager,
    audiences: DashboardAudience[],
  ): Promise<string[]> {
    const serving = new DashboardServingService(
      manager.getRepository(DashboardCategory),
      manager.getRepository(DashboardChart),
      manager.getRepository(DashboardChartSource),
      app!.get(DashboardService),
      app!.get(DashboardChartsService),
    );
    return (await serving.listCategories(audiences)).map((c) => c.code);
  }

  /**
   * Deja C14 solo con los gráficos indicados, lee si cada dashboard la lista y
   * revierte la transacción.
   */
  async function c14ListedWith(
    states: ChartState[],
    isActive = true,
  ): Promise<{ public: boolean; private: boolean }> {
    const runner = ds.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      const { manager } = runner;
      const category = await manager.findOneByOrFail(DashboardCategory, {
        code: C14,
      });
      const { categoryId } = category;
      await manager.update(DashboardCategory, { categoryId }, { isActive });
      await manager.update(
        DashboardChart,
        { categoryId },
        { archivedAt: new Date() },
      );
      for (const [i, state] of states.entries()) {
        await manager.insert(DashboardChart, {
          categoryId,
          title: `Spec120 gráfico ${i + 1}`,
          sourceKind: 'entity_metric',
          entityMetricKey: 'farms_by_crop',
          chartKind: 'horizontal-bars',
          ...state,
        });
      }
      return {
        public: (await codesFor(manager, PUBLIC_AUDIENCES)).includes(C14),
        private: (await codesFor(manager, PRIVATE_AUDIENCES)).includes(C14),
      };
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  }

  // ── C4 ──────────────────────────────────────────────────────────────────

  describe('C4 — C14 se lista solo si tiene gráficos que mostrar', () => {
    it('C4 — sin gráficos vigentes no aparece en ningún dashboard', async () => {
      expect(await c14ListedWith([])).toEqual({
        public: false,
        private: false,
      });
    });

    it('C4 — con solo borradores o archivados tampoco aparece', async () => {
      expect(
        await c14ListedWith([
          { audience: 'public', status: 'draft', archivedAt: null },
          { audience: 'public', status: 'published', archivedAt: new Date() },
        ]),
      ).toEqual({ public: false, private: false });
    });

    it('C4 — con un gráfico privado publicado aparece solo en el privado', async () => {
      expect(
        await c14ListedWith([
          { audience: 'private', status: 'published', archivedAt: null },
        ]),
      ).toEqual({ public: false, private: true });
    });

    it('C4 — regresión: con un gráfico público publicado aparece en ambos', async () => {
      expect(
        await c14ListedWith([
          { audience: 'public', status: 'published', archivedAt: null },
        ]),
      ).toEqual({ public: true, private: true });
    });

    it('C4 — regresión: inactiva no aparece aunque tenga gráficos', async () => {
      expect(
        await c14ListedWith(
          [{ audience: 'public', status: 'published', archivedAt: null }],
          false,
        ),
      ).toEqual({ public: false, private: false });
    });

    it('C4 — regresión: GET /categories conserva su forma', async () => {
      const res = await http().get('/api/dashboard/categories').expect(200);
      const categories = res.body as ServedCategory[];
      expect(Array.isArray(categories)).toBe(true);
      for (const category of categories) {
        expect(typeof category.code).toBe('string');
        expect(typeof category.name).toBe('string');
        expect(category).toHaveProperty('description');
      }
    });
  });

  // ── C11 ─────────────────────────────────────────────────────────────────

  describe('C11 — los endpoints de agregación se conservan', () => {
    it('C11 — regresión: GET /overview responde 200 con su contrato', async () => {
      const res = await http().get('/api/dashboard/overview').expect(200);
      expect(Object.keys(res.body as object).sort()).toEqual([
        'age',
        'byActorType',
        'byCrop',
        'byDepartment',
        'experienceYears',
        'suppressed',
        'totalCount',
      ]);
    });

    it('C11 — regresión: GET /department-counts responde 200 con una lista', async () => {
      const res = await http()
        .get('/api/dashboard/department-counts')
        .expect(200);
      expect(Array.isArray(res.body)).toBe(true);
    });

    it('C11 — regresión: GET /digital-demand responde 200 con su contrato', async () => {
      const res = await http().get('/api/dashboard/digital-demand').expect(200);
      const body = res.body as Record<string, unknown>;
      for (const key of [
        'suppressed',
        'acceptanceIndex',
        'likertRanking',
        'indexByCut',
        'barriersRadar',
        'adoptionBarriers',
        'institutionTrust',
        'digitalSkills',
        'platforms',
        'preferredChannel',
      ]) {
        expect(body).toHaveProperty(key);
      }
    });

    it('C11 — regresión: GET /kpis responde 200 con sus cinco indicadores', async () => {
      const res = await http().get('/api/dashboard/kpis').expect(200);
      expect((res.body as { key: string }[]).map((k) => k.key)).toEqual([
        'farmerCount',
        'farmCount',
        'instrumentCatalog',
        'internetAccess',
        'acceptanceIndex',
      ]);
    });

    it.each([
      ['getDigitalDemand', true],
      ['getKpis', true],
      ['getOverview', false],
      ['getDepartmentCounts', false],
    ] as const)(
      'C11 — Swagger: %s marcado como obsoleto = %s',
      (method, deprecated) => {
        const handler = Object.getOwnPropertyDescriptor(
          DashboardController.prototype,
          method,
        )?.value as object;
        const operation = Reflect.getMetadata(
          'swagger/apiOperation',
          handler,
        ) as { deprecated?: boolean };
        expect(operation.deprecated ?? false).toBe(deprecated);
      },
    );
  });
});
