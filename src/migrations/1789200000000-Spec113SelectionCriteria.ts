import { MigrationInterface, QueryRunner } from 'typeorm';

// Spec 113 — criterios de preselección y selección de unidades productivas.
// No destructiva: tablas nuevas y vacías y dos columnas aditivas.
//
//   selection_criteria                       catálogo (versión, archivado; sin borrado por API)
//   selection_criterion_departments / _crops ámbito; vacío = todos
//   selection_criterion_conditions           condiciones del criterio
//   selection_criterion_condition_questions  preguntas equivalentes de cada condición
//   selection_criterion_revisions            historial inalterable de la definición
//   farm_criterion_overrides                 ajuste manual vigente por finca × criterio
//   farm_criterion_override_events           historial inalterable de los ajustes
//   questions.is_sensitive                   marca de pregunta sensible (D113-6)
//   farm_selection_events.criteria_snapshot  resumen de criterios en cada decisión del 99
//
// `version` es el control de edición y la clave de cada revisión (sube también
// al archivar o restaurar); `definition_version` solo sube cuando cambia la
// definición, y es contra ella que un ajuste manual queda desactualizado.
//
// Los resultados automáticos NO se guardan: se calculan al leer (C20).
// `questions` y `farms` se protegen con RESTRICT: una pregunta usada por un
// criterio o una finca con ajustes no se borran.
export class Spec113SelectionCriteria1789200000000 implements MigrationInterface {
  name = 'Spec113SelectionCriteria1789200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "selection_criteria" (
        "criterion_id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "name" character varying(255) NOT NULL,
        "description" text,
        "phase" character varying(20) NOT NULL,
        "kind" character varying(20) NOT NULL,
        "weight" character varying(20) NOT NULL,
        "combination" character varying(10) NOT NULL DEFAULT 'all',
        "sort_order" integer NOT NULL DEFAULT 0,
        "version" integer NOT NULL DEFAULT 1,
        "definition_version" integer NOT NULL DEFAULT 1,
        "archived_at" TIMESTAMP,
        "created_by" uuid,
        "updated_by" uuid,
        "created_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PK_selection_criteria" PRIMARY KEY ("criterion_id"),
        CONSTRAINT "CHK_selection_criteria_phase" CHECK ("phase" IN ('preselection', 'selection')),
        CONSTRAINT "CHK_selection_criteria_kind" CHECK ("kind" IN ('inclusion', 'exclusion')),
        CONSTRAINT "CHK_selection_criteria_weight" CHECK ("weight" IN ('mandatory', 'desirable')),
        CONSTRAINT "CHK_selection_criteria_combination" CHECK ("combination" IN ('all', 'any')),
        CONSTRAINT "CHK_selection_criteria_exclusion_mandatory" CHECK (NOT ("kind" = 'exclusion' AND "weight" = 'desirable'))
      )`);
    await queryRunner.query(`
      CREATE TABLE "selection_criterion_departments" (
        "criterion_id" uuid NOT NULL,
        "department_id" uuid NOT NULL,
        CONSTRAINT "PK_selection_criterion_departments" PRIMARY KEY ("criterion_id", "department_id"),
        CONSTRAINT "FK_selection_criterion_departments_criterion" FOREIGN KEY ("criterion_id") REFERENCES "selection_criteria"("criterion_id") ON DELETE CASCADE,
        CONSTRAINT "FK_selection_criterion_departments_department" FOREIGN KEY ("department_id") REFERENCES "departments"("department_id") ON DELETE RESTRICT
      )`);
    await queryRunner.query(`
      CREATE TABLE "selection_criterion_crops" (
        "criterion_id" uuid NOT NULL,
        "crop_id" uuid NOT NULL,
        CONSTRAINT "PK_selection_criterion_crops" PRIMARY KEY ("criterion_id", "crop_id"),
        CONSTRAINT "FK_selection_criterion_crops_criterion" FOREIGN KEY ("criterion_id") REFERENCES "selection_criteria"("criterion_id") ON DELETE CASCADE,
        CONSTRAINT "FK_selection_criterion_crops_crop" FOREIGN KEY ("crop_id") REFERENCES "types_of_crops"("crop_id") ON DELETE RESTRICT
      )`);
    await queryRunner.query(`
      CREATE TABLE "selection_criterion_conditions" (
        "condition_id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "criterion_id" uuid NOT NULL,
        "operator" character varying(20) NOT NULL,
        "option_ids" uuid array NOT NULL DEFAULT '{}',
        "unit_option_ids" uuid array NOT NULL DEFAULT '{}',
        "value" double precision,
        "value_to" double precision,
        "quantifier" character varying(10) NOT NULL DEFAULT 'any',
        "sort_order" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_selection_criterion_conditions" PRIMARY KEY ("condition_id"),
        CONSTRAINT "CHK_selection_criterion_conditions_quantifier" CHECK ("quantifier" IN ('any', 'all')),
        CONSTRAINT "FK_selection_criterion_conditions_criterion" FOREIGN KEY ("criterion_id") REFERENCES "selection_criteria"("criterion_id") ON DELETE CASCADE
      )`);
    await queryRunner.query(
      `CREATE INDEX "IDX_selection_criterion_conditions_criterion" ON "selection_criterion_conditions" ("criterion_id")`,
    );
    await queryRunner.query(`
      CREATE TABLE "selection_criterion_condition_questions" (
        "condition_id" uuid NOT NULL,
        "question_id" uuid NOT NULL,
        "sort_order" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_selection_criterion_condition_questions" PRIMARY KEY ("condition_id", "question_id"),
        CONSTRAINT "FK_selection_criterion_condition_questions_condition" FOREIGN KEY ("condition_id") REFERENCES "selection_criterion_conditions"("condition_id") ON DELETE CASCADE,
        CONSTRAINT "FK_selection_criterion_condition_questions_question" FOREIGN KEY ("question_id") REFERENCES "questions"("question_id") ON DELETE RESTRICT
      )`);
    await queryRunner.query(
      `CREATE INDEX "IDX_selection_criterion_condition_questions_question" ON "selection_criterion_condition_questions" ("question_id")`,
    );
    await queryRunner.query(`
      CREATE TABLE "selection_criterion_revisions" (
        "revision_id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "criterion_id" uuid NOT NULL,
        "version" integer NOT NULL,
        "definition" jsonb NOT NULL,
        "user_id" uuid,
        "user_name" character varying(255) NOT NULL,
        "created_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PK_selection_criterion_revisions" PRIMARY KEY ("revision_id"),
        CONSTRAINT "UQ_selection_criterion_revisions_version" UNIQUE ("criterion_id", "version"),
        CONSTRAINT "FK_selection_criterion_revisions_criterion" FOREIGN KEY ("criterion_id") REFERENCES "selection_criteria"("criterion_id") ON DELETE CASCADE
      )`);
    await queryRunner.query(`
      CREATE TABLE "farm_criterion_overrides" (
        "farm_id" uuid NOT NULL,
        "criterion_id" uuid NOT NULL,
        "status" character varying(20) NOT NULL,
        "reason" text NOT NULL,
        "auto_status_at_override" character varying(20) NOT NULL,
        "criterion_version" integer NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "updated_by" uuid,
        "updated_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PK_farm_criterion_overrides" PRIMARY KEY ("farm_id", "criterion_id"),
        CONSTRAINT "CHK_farm_criterion_overrides_status" CHECK ("status" IN ('cumple', 'parcial', 'no_cumple', 'no_aplica')),
        CONSTRAINT "FK_farm_criterion_overrides_farm" FOREIGN KEY ("farm_id") REFERENCES "farms"("farm_id") ON DELETE RESTRICT,
        CONSTRAINT "FK_farm_criterion_overrides_criterion" FOREIGN KEY ("criterion_id") REFERENCES "selection_criteria"("criterion_id") ON DELETE CASCADE
      )`);
    await queryRunner.query(`
      CREATE TABLE "farm_criterion_override_events" (
        "event_id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "farm_id" uuid NOT NULL,
        "criterion_id" uuid NOT NULL,
        "from_status" character varying(20),
        "to_status" character varying(20),
        "reason" text NOT NULL,
        "auto_status" character varying(20) NOT NULL,
        "criterion_version" integer NOT NULL,
        "user_id" uuid,
        "user_name" character varying(255) NOT NULL,
        "created_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PK_farm_criterion_override_events" PRIMARY KEY ("event_id"),
        CONSTRAINT "FK_farm_criterion_override_events_farm" FOREIGN KEY ("farm_id") REFERENCES "farms"("farm_id") ON DELETE RESTRICT,
        CONSTRAINT "FK_farm_criterion_override_events_criterion" FOREIGN KEY ("criterion_id") REFERENCES "selection_criteria"("criterion_id") ON DELETE CASCADE
      )`);
    await queryRunner.query(
      `CREATE INDEX "IDX_farm_criterion_override_events_farm" ON "farm_criterion_override_events" ("farm_id", "created_at" DESC)`,
    );
    await queryRunner.query(
      `ALTER TABLE "questions" ADD "is_sensitive" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "farm_selection_events" ADD "criteria_snapshot" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "farm_selection_events" DROP COLUMN "criteria_snapshot"`,
    );
    await queryRunner.query(
      `ALTER TABLE "questions" DROP COLUMN "is_sensitive"`,
    );
    await queryRunner.query(`DROP TABLE "farm_criterion_override_events"`);
    await queryRunner.query(`DROP TABLE "farm_criterion_overrides"`);
    await queryRunner.query(`DROP TABLE "selection_criterion_revisions"`);
    await queryRunner.query(
      `DROP TABLE "selection_criterion_condition_questions"`,
    );
    await queryRunner.query(`DROP TABLE "selection_criterion_conditions"`);
    await queryRunner.query(`DROP TABLE "selection_criterion_crops"`);
    await queryRunner.query(`DROP TABLE "selection_criterion_departments"`);
    await queryRunner.query(`DROP TABLE "selection_criteria"`);
  }
}
