import { MigrationInterface, QueryRunner } from 'typeorm';

// Spec 104 (H8 del spec 83), etapa C — retirar `farmers.farm_id` (DH8-7).
//
// La columna era el ESPEJO de la finca principal desde el spec 94: la fuente de
// verdad es `farmer_farms` (`is_primary`) y `farm` en la API se calcula desde
// ahí. Solo se retira la columna; el campo `farm` sigue en el contrato.
//
// Antes de borrar, se aborta si algún productor tiene en `farm_id` una finca
// sin vínculo en `farmer_farms`: esa relación se perdería (el backfill del
// spec 94 los vinculó a todos, así que no debería haber ninguno).
//
// Reversible: el `down` recrea la columna (con su FK `ON DELETE SET NULL`) y la
// rellena con la finca principal de `farmer_farms`.
const FARM_FK = 'FK_5e7f35a34fbefb27118c9b728a4';

export class Spec104DropFarmerFarmId1789700000000 implements MigrationInterface {
  name = 'Spec104DropFarmerFarmId1789700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const [orphans] = (await queryRunner.query(
      `SELECT count(*)::int AS n FROM "farmers" f
        WHERE f."farm_id" IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM "farmer_farms" ff
                           WHERE ff."farmer_id" = f."id" AND ff."farm_id" = f."farm_id")`,
    )) as { n: number }[];
    if (Number(orphans.n) > 0) {
      throw new Error(
        `Spec104DropFarmerFarmId: ${orphans.n} productor(es) tienen en farmers.farm_id ` +
          'una finca sin vínculo en farmer_farms. Vincularlos antes de retirar la columna.',
      );
    }
    // El espejo pudo divergir: un productor con `farm_id` cuyo vínculo a esa
    // finca existe pero no es principal, y sin ninguna otra principal (hay 1
    // así en producción, medido el 2026-12-14). Sin esto quedaría con
    // `farm: null`; se promueve ese vínculo para conservar la finca que hoy
    // devuelve la API. El índice único parcial admite una principal por
    // productor, y aquí no tiene ninguna.
    await queryRunner.query(
      `UPDATE "farmer_farms" ff SET "is_primary" = true
         FROM "farmers" f
        WHERE ff."farmer_id" = f."id" AND ff."farm_id" = f."farm_id"
          AND NOT ff."is_primary"
          AND NOT EXISTS (SELECT 1 FROM "farmer_farms" p
                           WHERE p."farmer_id" = f."id" AND p."is_primary")`,
    );
    // Criterio 3 (DH8-1): toda encuesta con sesión de campaña conserva el
    // nombre de su campaña. Las sincronizadas por tabletas atrasadas después de
    // la etapa A quedaron sin él (7 en producción, del 25 al 30-11-2026); se
    // rellena desde las tablas de campañas, que se conservan. Idempotente.
    await queryRunner.query(
      `UPDATE "surveys" s SET "legacy_campaign_name" = c."name"
         FROM "campaign_sessions" cs
         JOIN "campaigns" c ON c."campaign_id" = cs."campaign_id"
        WHERE cs."session_id" = s."campaign_session_id"
          AND s."legacy_campaign_name" IS NULL`,
    );
    // Borrar la columna arrastra su FK, se llame como se llame.
    await queryRunner.query(`ALTER TABLE "farmers" DROP COLUMN "farm_id"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "farmers" ADD "farm_id" uuid`);
    await queryRunner.query(
      `UPDATE "farmers" f SET "farm_id" = ff."farm_id"
         FROM "farmer_farms" ff
        WHERE ff."farmer_id" = f."id" AND ff."is_primary"`,
    );
    await queryRunner.query(
      `ALTER TABLE "farmers" ADD CONSTRAINT "${FARM_FK}"
         FOREIGN KEY ("farm_id") REFERENCES "farms"("farm_id")
         ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }
}
