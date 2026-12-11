import { MigrationInterface, QueryRunner } from 'typeorm';

// Spec 118 — corrección de respuestas de encuestas ya sincronizadas. Aditiva:
// una tabla de eventos inalterable (sin endpoints que la editen o borren) y un
// contador de revisión por encuesta para la concurrencia optimista.
// `user_id` no es FK a propósito: el historial sobrevive al usuario (mismo
// criterio que `data_export_logs`).
export class Spec118ResponseCorrections1789600000000 implements MigrationInterface {
  name = 'Spec118ResponseCorrections1789600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "surveys" ADD "correction_revision" integer NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `CREATE TABLE "response_correction_events" (
        "event_id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "survey_id" uuid NOT NULL,
        "question_id" uuid NOT NULL,
        "revision" integer NOT NULL,
        "before" jsonb,
        "after" jsonb NOT NULL,
        "reason" text NOT NULL,
        "user_id" uuid,
        "user_name" character varying(255) NOT NULL,
        "api_key_id" uuid,
        "change_request_id" uuid,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_response_correction_events" PRIMARY KEY ("event_id"),
        CONSTRAINT "UQ_response_correction_events_revision" UNIQUE ("survey_id", "revision"),
        CONSTRAINT "FK_response_correction_events_survey" FOREIGN KEY ("survey_id")
          REFERENCES "surveys"("survey_id") ON DELETE CASCADE,
        CONSTRAINT "FK_response_correction_events_question" FOREIGN KEY ("question_id")
          REFERENCES "questions"("question_id") ON DELETE CASCADE,
        CONSTRAINT "FK_response_correction_events_change_request" FOREIGN KEY ("change_request_id")
          REFERENCES "change_requests"("change_request_id") ON DELETE SET NULL
      )`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_response_correction_events_survey" ON "response_correction_events" ("survey_id", "created_at" DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const [{ count }] = (await queryRunner.query(
      `SELECT count(*)::int AS count FROM "response_correction_events"`,
    )) as { count: number }[];
    if (count > 0) {
      throw new Error(
        'Spec 118: hay correcciones registradas; revertir destruiría el historial inalterable.',
      );
    }
    await queryRunner.query(`DROP TABLE "response_correction_events"`);
    await queryRunner.query(
      `ALTER TABLE "surveys" DROP COLUMN "correction_revision"`,
    );
  }
}
