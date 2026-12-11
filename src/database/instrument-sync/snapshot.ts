import { DataSource, EntityManager } from 'typeorm';
import { InstrumentManifest } from './types';
import { buildPlan } from './plan';
import { applyPlan } from './apply';
import { exportManifest } from './export';
import { CampaignSnapshotCampaign, insertCampaigns } from './campaigns';
import {
  assertCriterionLinksResolvable,
  clearCriterionLinks,
  lockAndSaveCriterionLinks,
  restoreCriterionLinks,
} from './criteria-links';
import {
  restoreDashboardSources,
  saveDashboardSources,
} from './dashboard-sources';

/**
 * Spec 84, Fase 3 — reemplaza TODO el contenido de instrumentos de un
 * destino por el de un manifiesto, conservando los UUID de origen. Pensado
 * para copiar producción a desarrollo (Fase 7): antes de insertar, borra en
 * el destino las encuestas de prueba y todo lo que depende de ellas.
 *
 * **Nunca contra producción** — `guard.isProduction` lo bloquea de plano,
 * sin excepción de flag: esta operación reemplaza contenido a ciegas, no es
 * la promoción cuidadosa de `buildPlan`/`applyPlan`.
 *
 * Tablas que se vacían, en orden (hijo → padre), y solo esas — si Postgres
 * reporta una tabla con una FK hacia `surveys`/`instruments`/`campaigns` que
 * no está en esta lista, se aborta sin borrar nada (columna nueva que este
 * script todavía no conoce, más segura de revisar a mano que de adivinar).
 */
const TABLES_TO_CLEAR = [
  'media_attachments',
  'responses',
  'consent_records',
  'farmer_document_collisions',
  // Spec 95 — alias de identidad provisional y discrepancias: dependen de
  // `surveys`, así que se vacían antes que ella.
  'farmer_client_aliases',
  'entity_field_discrepancies',
  // Spec 118 — historial de correcciones: depende de `surveys` y de `questions`.
  'response_correction_events',
  'surveys_instruments',
  'campaign_sessions_crops',
  'step_conditions',
  'surveys',
  'campaign_sessions',
  'campaign_steps',
  'campaigns',
  'options_question',
  'questions',
  'instruments_actor_types',
  // Spec 98 — cultivos a los que aplica cada instrumento: dependen de
  // `instruments`. El manifiesto no los lleva (ni `scope_level`): tras el
  // snapshot se repuebla con `pnpm seed:instrument-scope -- --env development`.
  'instruments_crops',
  'sections',
  'instruments',
] as const;

/** Nunca se tocan: agricultores y fincas de prueba se conservan (decisión del usuario, spec 84). */
const PRESERVED_TABLES = [
  'farmers',
  'farms',
  'farms_crops',
  'farm_plots',
  // Spec 94 — vínculos productor ↔ finca: dependen de farmers/farms, no de
  // las tablas que se vacían, y se conservan junto con ellos.
  'farmer_farms',
  // Spec 108 — fuentes de los gráficos del constructor: dependen de `questions`
  // (CASCADE), se guardan antes del borrado y se restauran al final.
  'dashboard_chart_sources',
  // Spec 113 — vínculos condición ↔ pregunta (RESTRICT): se quitan y se
  // restauran por UUID; ver `criteria-links.ts`.
  'selection_criterion_condition_questions',
];

export interface SnapshotGuard {
  /** El propio llamador certifica explícitamente que el destino NO es producción. */
  isProduction: boolean;
}

export async function snapshot(
  ds: DataSource,
  manifest: InstrumentManifest,
  guard: SnapshotGuard,
  /**
   * Campañas del origen (`exportCampaigns`). `snapshot()` borra las del
   * destino siempre; si no se pasan, el destino queda sin ninguna campaña —
   * útil solo si se van a crear a mano. Ver `campaigns.ts`.
   */
  campaigns: CampaignSnapshotCampaign[] = [],
): Promise<void> {
  if (guard.isProduction) {
    throw new Error(
      'snapshot() nunca se ejecuta contra producción — reemplaza contenido a ciegas.',
    );
  }

  await assertNoUnknownDependents(ds);

  // Todo en una sola transacción: los vínculos de los criterios y las fuentes
  // de gráficos solo viven en memoria entre el borrado y la restauración, así
  // que cualquier fallo debe deshacer también el borrado.
  await ds.transaction((manager) =>
    replaceContent(manager, manifest, campaigns),
  );
}

async function replaceContent(
  manager: EntityManager,
  manifest: InstrumentManifest,
  campaigns: CampaignSnapshotCampaign[],
): Promise<void> {
  const savedCriterionLinks = await lockAndSaveCriterionLinks(manager);
  assertCriterionLinksResolvable(savedCriterionLinks, manifest);

  const savedChartSources = await saveDashboardSources(manager);

  await clearCriterionLinks(manager, savedCriterionLinks);
  for (const table of TABLES_TO_CLEAR) {
    await manager.query(`DELETE FROM ${table}`);
  }

  // Insertar en orden padre → hijo, conservando los UUID de origen. Reutiliza
  // el motor de plan/aplicación: comparar "nada" (base vacío) contra el
  // manifiesto deseado produce exactamente los `create` que hacen falta, en
  // el orden correcto, sin duplicar la lógica de escritura de `apply.ts`.
  const empty: InstrumentManifest = {
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    instruments: [],
  };
  const plan = buildPlan({ base: empty, desired: manifest, current: empty });
  await applyPlan(manager, plan);

  if (savedCriterionLinks.length > 0) {
    await restoreCriterionLinks(manager, savedCriterionLinks);
    console.log(
      `Criterios de selección: ${savedCriterionLinks.length} vínculos con preguntas restaurados.`,
    );
  }

  // Las campañas van después de los instrumentos: `campaign_steps.instrument_id`
  // es RESTRICT y `step_conditions.condition_question_id` apunta a `questions`.
  if (campaigns.length > 0) {
    await insertCampaigns(manager, campaigns);
  }

  // Spec 108 — restaurar las fuentes de gráficos (por UUID o por huella).
  if (savedChartSources.length > 0) {
    const report = await restoreDashboardSources(manager, savedChartSources);
    console.log(
      `Fuentes de gráficos: ${report.kept} conservadas, ${report.rebuilt} reconstruidas por huella, ${report.unresolved.length} sin resolver.`,
    );
    for (const u of report.unresolved) {
      console.warn(
        `  Sin resolver: gráfico ${u.chart_id} · ${u.instrument_code_snapshot ?? '-'} · "${u.question_text_snapshot}"`,
      );
    }
  }

  // Verificación final: el destino debe coincidir con el manifiesto pedido.
  const after = await exportManifest(manager, {
    instrumentIds: manifest.instruments.map((i) => i.instrumentId),
  });
  const verifyPlan = buildPlan({
    base: manifest,
    desired: manifest,
    current: after,
  });
  if (verifyPlan.operations.length > 0 || verifyPlan.conflicts.length > 0) {
    throw new Error(
      'El snapshot no quedó idéntico al manifiesto de origen — revisar manualmente antes de continuar.',
    );
  }
}

/**
 * Antes de borrar, confirma que no hay ninguna tabla con una FK hacia
 * `surveys`, `instruments`, `sections`, `questions`, `options_question` o
 * `campaigns` que no esté en `TABLES_TO_CLEAR` o `PRESERVED_TABLES`.
 *
 * Exportada (spec 94, C12) para poder probar la guarda sin vaciar desarrollo.
 */
export async function assertNoUnknownDependents(ds: DataSource): Promise<void> {
  const rows = await ds.query<{ dependent_table: string }[]>(
    `SELECT DISTINCT tc.table_name AS dependent_table
     FROM information_schema.table_constraints tc
     JOIN information_schema.constraint_column_usage ccu
       ON ccu.constraint_name = tc.constraint_name
     WHERE tc.constraint_type = 'FOREIGN KEY'
       AND ccu.table_name = ANY($1)`,
    [
      [
        'surveys',
        'instruments',
        'sections',
        'questions',
        'options_question',
        'campaigns',
        'campaign_sessions',
      ],
    ],
  );
  const known = new Set([...TABLES_TO_CLEAR, ...PRESERVED_TABLES]);
  const unknown = rows
    .map((r) => r.dependent_table)
    .filter((table) => !known.has(table as (typeof TABLES_TO_CLEAR)[number]));
  if (unknown.length > 0) {
    throw new Error(
      `snapshot() no reconoce estas tablas dependientes: ${[...new Set(unknown)].join(', ')}. ` +
        'Revisar y agregarlas a TABLES_TO_CLEAR o PRESERVED_TABLES antes de continuar.',
    );
  }
}
