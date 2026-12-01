import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

// Spec 116 — borradores de criterios. El esquema (CHECK, FK, índice único
// parcial) lo crea la migración `Spec116CriterionDrafts`; el servicio usa SQL.
// Los criterios, la matriz y el Excel no leen esta tabla (D116-1).

export const DRAFT_STATUSES = ['open', 'published', 'discarded'] as const;
export const DRAFT_ORIGINS = ['user', 'api_key'] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];
export type DraftOrigin = (typeof DRAFT_ORIGINS)[number];

// Los CHECK y el índice único parcial se declaran también aquí para que
// `schema:sync` no los pierda (C04: un solo borrador abierto por criterio).
@Index('UQ_selection_criterion_drafts_open', ['criterionId'], {
  unique: true,
  where: `"status" = 'open' AND "criterion_id" IS NOT NULL`,
})
@Index('IDX_selection_criterion_drafts_status', ['status', 'createdAt'])
@Check(
  'CHK_selection_criterion_drafts_status',
  `"status" IN ('open', 'published', 'discarded')`,
)
@Check(
  'CHK_selection_criterion_drafts_origin',
  `"origin" IN ('user', 'api_key')`,
)
@Check(
  'CHK_selection_criterion_drafts_base',
  `("criterion_id" IS NULL) = ("base_version" IS NULL)`,
)
@Check(
  'CHK_selection_criterion_drafts_published',
  `"status" <> 'published' OR "criterion_id" IS NOT NULL`,
)
@Check(
  'CHK_selection_criterion_drafts_born',
  `"base_version" IS DISTINCT FROM 0 OR "status" = 'published'`,
)
@Check(
  'CHK_selection_criterion_drafts_closed',
  `("status" = 'open') = ("closed_at" IS NULL)`,
)
@Entity({ name: 'selection_criterion_drafts' })
export class SelectionCriterionDraft {
  @PrimaryGeneratedColumn('uuid', { name: 'draft_id' })
  draftId: string;

  /** `null` = borrador de un criterio nuevo. */
  @Column({ name: 'criterion_id', type: 'uuid', nullable: true })
  criterionId: string | null;

  /** Versión del criterio sobre la que se escribió; `0` = nació de un borrador. */
  @Column({ name: 'base_version', type: 'int', nullable: true })
  baseVersion: number | null;

  @Column({ type: 'jsonb' })
  definition: unknown;

  @Column({ type: 'text', nullable: true })
  note: string | null;

  @Column({ type: 'varchar', length: 10, default: 'open' })
  status: DraftStatus;

  @Column({ type: 'varchar', length: 10 })
  origin: DraftOrigin;

  @Column({ type: 'int', default: 1 })
  version: number;

  @Column({ name: 'author_id', type: 'uuid', nullable: true })
  authorId: string | null;

  @Column({ name: 'author_name', type: 'varchar', length: 255 })
  authorName: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;

  @Column({ name: 'closed_by', type: 'uuid', nullable: true })
  closedBy: string | null;

  @Column({
    name: 'closed_by_name',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  closedByName: string | null;

  @Column({ name: 'closed_at', type: 'timestamp', nullable: true })
  closedAt: Date | null;
}
