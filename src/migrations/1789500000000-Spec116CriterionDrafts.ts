import { MigrationInterface, QueryRunner } from 'typeorm';

// Spec 116 — borradores de criterios y sensibilidad permanente. Aditiva:
// una tabla nueva y una columna con valor por defecto. `ever_sensitive` se
// inicializa con las revisiones y con las tablas actuales (solo enciende, se
// puede repetir). `down()` aborta si hay borradores o criterios marcados:
// revertir destaparía los ajustes anteriores de un criterio que dejó de usar
// el dato sensible.
export class Spec116CriterionDrafts1789500000000 implements MigrationInterface {
  name = 'Spec116CriterionDrafts1789500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "selection_criterion_drafts" (
        "draft_id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "criterion_id" uuid,
        "base_version" integer,
        "definition" jsonb NOT NULL,
        "note" text,
        "status" character varying(10) NOT NULL DEFAULT 'open',
        "origin" character varying(10) NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "author_id" uuid,
        "author_name" character varying(255) NOT NULL,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        "closed_by" uuid,
        "closed_by_name" character varying(255),
        "closed_at" TIMESTAMP,
        CONSTRAINT "PK_selection_criterion_drafts" PRIMARY KEY ("draft_id"),
        CONSTRAINT "FK_selection_criterion_drafts_criterion" FOREIGN KEY ("criterion_id")
          REFERENCES "selection_criteria"("criterion_id") ON DELETE CASCADE,
        CONSTRAINT "CHK_selection_criterion_drafts_status" CHECK ("status" IN ('open', 'published', 'discarded')),
        CONSTRAINT "CHK_selection_criterion_drafts_origin" CHECK ("origin" IN ('user', 'api_key')),
        CONSTRAINT "CHK_selection_criterion_drafts_base" CHECK (("criterion_id" IS NULL) = ("base_version" IS NULL)),
        CONSTRAINT "CHK_selection_criterion_drafts_published" CHECK ("status" <> 'published' OR "criterion_id" IS NOT NULL),
        CONSTRAINT "CHK_selection_criterion_drafts_born" CHECK ("base_version" IS DISTINCT FROM 0 OR "status" = 'published'),
        CONSTRAINT "CHK_selection_criterion_drafts_closed" CHECK (("status" = 'open') = ("closed_at" IS NULL))
      )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_selection_criterion_drafts_open" ON "selection_criterion_drafts" ("criterion_id") WHERE "status" = 'open' AND "criterion_id" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_selection_criterion_drafts_status" ON "selection_criterion_drafts" ("status", "created_at" DESC)`,
    );
    await queryRunner.query(
      `ALTER TABLE "selection_criteria" ADD "ever_sensitive" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `UPDATE "selection_criteria" c SET "ever_sensitive" = true
        WHERE
          -- tablas actuales
          EXISTS (SELECT 1 FROM "selection_criterion_conditions" cc
                   WHERE cc.criterion_id = c.criterion_id
                     AND cc.source = 'field' AND cc.field = 'farmer.age')
          OR EXISTS (SELECT 1 FROM "selection_criterion_condition_questions" cq
                       JOIN "selection_criterion_conditions" cc ON cc.condition_id = cq.condition_id
                       JOIN "questions" q ON q.question_id = cq.question_id
                      WHERE cc.criterion_id = c.criterion_id AND q.is_sensitive)
          -- revisiones: cualquier definición que tuvo
          OR EXISTS (SELECT 1 FROM "selection_criterion_revisions" r
                       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(r.definition->'conditions', '[]'::jsonb)) cond
                      WHERE r.criterion_id = c.criterion_id
                        AND cond->>'field' = 'farmer.age')
          OR EXISTS (SELECT 1 FROM "selection_criterion_revisions" r
                       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(r.definition->'conditions', '[]'::jsonb)) cond
                       CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(cond->'questionIds', '[]'::jsonb)) qid
                       JOIN "questions" q ON q.question_id = qid::uuid
                      WHERE r.criterion_id = c.criterion_id AND q.is_sensitive)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const drafts = (await queryRunner.query(
      `SELECT count(*)::int AS n FROM "selection_criterion_drafts"`,
    )) as { n: number }[];
    const marked = (await queryRunner.query(
      `SELECT count(*)::int AS n FROM "selection_criteria" WHERE "ever_sensitive"`,
    )) as { n: number }[];
    if (drafts[0].n > 0 || marked[0].n > 0) {
      throw new Error(
        `Spec 116: no se puede revertir, hay ${drafts[0].n} borrador(es) y ${marked[0].n} criterio(s) marcado(s) como sensibles. Revertir perdería ambos.`,
      );
    }
    await queryRunner.query(
      `ALTER TABLE "selection_criteria" DROP COLUMN "ever_sensitive"`,
    );
    await queryRunner.query(
      `DROP INDEX "IDX_selection_criterion_drafts_status"`,
    );
    await queryRunner.query(`DROP INDEX "UQ_selection_criterion_drafts_open"`);
    await queryRunner.query(`DROP TABLE "selection_criterion_drafts"`);
  }
}
