import { MigrationInterface, QueryRunner } from 'typeorm';

// Spec 114 — dos modos nuevos de combinar condiciones: `any_known` y
// `fallback`. Solo amplía el CHECK de `selection_criteria.combination`
// (varchar(10) alcanza). `up()` no altera filas; `down()` aborta si algún
// criterio, también archivado, usa un modo nuevo: no reescribe definiciones.
export class Spec114CombinationModes1789300000000 implements MigrationInterface {
  name = 'Spec114CombinationModes1789300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "selection_criteria" DROP CONSTRAINT "CHK_selection_criteria_combination"`,
    );
    await queryRunner.query(
      `ALTER TABLE "selection_criteria" ADD CONSTRAINT "CHK_selection_criteria_combination" CHECK ("combination" IN ('all', 'any', 'any_known', 'fallback'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT count(*)::int AS n FROM "selection_criteria" WHERE "combination" IN ('any_known', 'fallback')`,
    )) as { n: number }[];
    if (rows[0].n > 0) {
      throw new Error(
        `Spec 114: no se puede revertir, ${rows[0].n} criterio(s) usan «any_known» o «fallback». Devuélvalos a «all» o «any» desde el panel.`,
      );
    }
    await queryRunner.query(
      `ALTER TABLE "selection_criteria" DROP CONSTRAINT "CHK_selection_criteria_combination"`,
    );
    await queryRunner.query(
      `ALTER TABLE "selection_criteria" ADD CONSTRAINT "CHK_selection_criteria_combination" CHECK ("combination" IN ('all', 'any'))`,
    );
  }
}
