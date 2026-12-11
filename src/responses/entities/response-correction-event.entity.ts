import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

/** Valor de una respuesta tal como queda en el historial de correcciones. */
export interface CorrectionValue {
  optionIds: string[] | null;
  optionTexts: string[] | null;
  textValue: string | null;
  numericValue: number | null;
  booleanValue: boolean | null;
}

/**
 * Spec 118 — historial inalterable de correcciones: no hay endpoints que lo
 * editen ni borren. El primer `before` de cada pregunta es el valor de campo.
 */
@Entity({ name: 'response_correction_events' })
export class ResponseCorrectionEvent {
  @PrimaryGeneratedColumn('uuid', { name: 'event_id' })
  eventId: string;

  @Column({ name: 'survey_id', type: 'uuid' })
  surveyId: string;

  @Column({ name: 'question_id', type: 'uuid' })
  questionId: string;

  @Column({ type: 'integer' })
  revision: number;

  @Column({ type: 'jsonb', nullable: true })
  before: CorrectionValue | null;

  @Column({ type: 'jsonb' })
  after: CorrectionValue;

  @Column({ type: 'text' })
  reason: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId: string | null;

  @Column({ name: 'user_name', type: 'varchar', length: 255 })
  userName: string;

  @Column({ name: 'api_key_id', type: 'uuid', nullable: true })
  apiKeyId: string | null;

  @Column({ name: 'change_request_id', type: 'uuid', nullable: true })
  changeRequestId: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}
