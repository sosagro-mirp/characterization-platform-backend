import * as dotenv from 'dotenv';
import { DataSource } from 'typeorm';

/**
 * Spec 104 — verificación de SOLO LECTURA (`pnpm spec104:verify`).
 * Imprime los conteos de `surveys`, `responses`, de las cinco tablas de
 * campañas y de productores y vínculos con finca. Se corre ANTES y DESPUÉS de
 * cada migración del spec y los conteos deben ser idénticos.
 *
 * - Etapa A (`Spec104ArchiveCampaigns`): ninguna encuesta con sesión queda sin
 *   `legacy_campaign_name`.
 * - Etapa C (`Spec104DropFarmerFarmId`): mientras exista `farmers.farm_id`,
 *   ningún productor puede tener ahí una finca sin vínculo en `farmer_farms`
 *   (la migración se negaría a correr); después, informa que la columna se
 *   retiró.
 */
const TABLES = [
  'surveys',
  'responses',
  'campaigns',
  'campaign_steps',
  'step_conditions',
  'campaign_sessions',
  'campaign_sessions_crops',
  'farmers',
  'farmer_farms',
];

async function main(): Promise<void> {
  dotenv.config();
  const url = process.env.SPEC104_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error('Falta SPEC104_DATABASE_URL o DATABASE_URL.');
  const parsed = new URL(url);
  console.log(
    `spec104:verify (solo lectura) → ${parsed.hostname}${parsed.pathname}\n`,
  );

  const ds = new DataSource({
    type: 'postgres',
    url,
    ssl: url.includes('neon.tech') ? { rejectUnauthorized: false } : false,
    synchronize: false,
    logging: false,
  });
  await ds.initialize();
  const runner = ds.createQueryRunner();
  try {
    await runner.startTransaction();
    await runner.query('SET TRANSACTION READ ONLY');
    for (const t of TABLES) {
      // Un error dentro de la transacción abortaría las consultas siguientes:
      // se comprueba la existencia antes de contar.
      const [exists] = (await runner.query(
        `SELECT to_regclass($1) IS NOT NULL AS ok`,
        [`public."${t}"`],
      )) as { ok: boolean }[];
      const rows = exists.ok
        ? ((await runner.query(`SELECT count(*)::text AS n FROM "${t}"`)) as {
            n: string;
          }[])
        : null;
      console.log(`${t.padEnd(26)} ${rows ? rows[0].n : 'no existe'}`);
    }
    const col = (await runner.query(
      `SELECT count(*)::text AS c FROM information_schema.columns
        WHERE table_name = 'surveys' AND column_name = 'legacy_campaign_name'`,
    )) as { c: string }[];
    if (col[0].c === '1') {
      const [r] = (await runner.query(
        `SELECT count(*)::text AS n FROM surveys
          WHERE campaign_session_id IS NOT NULL AND legacy_campaign_name IS NULL`,
      )) as { n: string }[];
      console.log(`\nsin legacy_campaign_name con sesión: ${r.n}`);
      if (r.n !== '0') process.exitCode = 1;
    } else {
      console.log('\nschemaReady: false (migración aún no aplicada)');
    }

    // Etapa C — `farmers.farm_id` (espejo de la finca principal).
    const farmIdCol = (await runner.query(
      `SELECT count(*)::text AS c FROM information_schema.columns
        WHERE table_name = 'farmers' AND column_name = 'farm_id'`,
    )) as { c: string }[];
    const [primaries] = (await runner.query(
      `SELECT count(*)::text AS n FROM farmer_farms WHERE is_primary`,
    )) as { n: string }[];
    console.log(`vínculos principales (farmer_farms): ${primaries.n}`);
    if (farmIdCol[0].c === '1') {
      const [unlinked] = (await runner.query(
        `SELECT count(*)::text AS n FROM farmers f
          WHERE f.farm_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM farmer_farms ff
                             WHERE ff.farmer_id = f.id AND ff.farm_id = f.farm_id)`,
      )) as { n: string }[];
      console.log(
        `farmers.farm_id: existe; con finca sin vínculo en farmer_farms: ${unlinked.n}`,
      );
      if (unlinked.n !== '0') process.exitCode = 1;
    } else {
      console.log('farmers.farm_id: retirada (etapa C aplicada)');
    }
  } finally {
    await runner.rollbackTransaction();
    await runner.release();
    await ds.destroy();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
