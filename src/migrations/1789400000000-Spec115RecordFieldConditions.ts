import { MigrationInterface, QueryRunner } from 'typeorm';

// Spec 115 — condiciones sobre campos de la ficha. Aditiva: las filas
// actuales quedan en `source = 'question'`. `catalog_ids` va aparte de
// `option_ids`, que leen las guardas de opciones de pregunta.
// `down()` aborta si hay condiciones de campo, también en criterios archivados.
export class Spec115RecordFieldConditions1789400000000 implements MigrationInterface {
  name = 'Spec115RecordFieldConditions1789400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "selection_criterion_conditions" ADD "source" character varying(10) NOT NULL DEFAULT 'question'`,
    );
    await queryRunner.query(
      `ALTER TABLE "selection_criterion_conditions" ADD "field" character varying(30)`,
    );
    await queryRunner.query(
      `ALTER TABLE "selection_criterion_conditions" ADD "catalog_ids" uuid array NOT NULL DEFAULT '{}'`,
    );
    await queryRunner.query(
      `ALTER TABLE "selection_criterion_conditions" ADD CONSTRAINT "CHK_selection_criterion_conditions_source" CHECK ("source" IN ('question', 'field'))`,
    );
    await queryRunner.query(
      `ALTER TABLE "selection_criterion_conditions" ADD CONSTRAINT "CHK_selection_criterion_conditions_field" CHECK (("source" = 'field') = ("field" IS NOT NULL))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT count(*)::int AS n FROM "selection_criterion_conditions" WHERE "source" = 'field'`,
    )) as { n: number }[];
    if (rows[0].n > 0) {
      throw new Error(
        `Spec 115: no se puede revertir, ${rows[0].n} condición(es) usan campos de la ficha. Quítelas desde el panel.`,
      );
    }
    await queryRunner.query(
      `ALTER TABLE "selection_criterion_conditions" DROP CONSTRAINT "CHK_selection_criterion_conditions_field"`,
    );
    await queryRunner.query(
      `ALTER TABLE "selection_criterion_conditions" DROP CONSTRAINT "CHK_selection_criterion_conditions_source"`,
    );
    await queryRunner.query(
      `ALTER TABLE "selection_criterion_conditions" DROP COLUMN "catalog_ids"`,
    );
    await queryRunner.query(
      `ALTER TABLE "selection_criterion_conditions" DROP COLUMN "field"`,
    );
    await queryRunner.query(
      `ALTER TABLE "selection_criterion_conditions" DROP COLUMN "source"`,
    );
  }
}
