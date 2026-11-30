import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export const OVERRIDE_STATUSES = [
  'cumple',
  'parcial',
  'no_cumple',
  'no_aplica',
] as const;
export type OverrideStatus = (typeof OVERRIDE_STATUSES)[number];

/** Spec 113 — ajuste manual vigente por finca × criterio. Sin fila = automático. */
@Entity({ name: 'farm_criterion_overrides' })
export class FarmCriterionOverride {
  @PrimaryColumn('uuid', { name: 'farm_id' })
  farmId: string;

  @PrimaryColumn('uuid', { name: 'criterion_id' })
  criterionId: string;

  @Column({ type: 'varchar', length: 20 })
  status: OverrideStatus;

  @Column({ type: 'text' })
  reason: string;

  /** Resultado automático al ajustar: si cambia después, el ajuste queda desactualizado. */
  @Column({ name: 'auto_status_at_override', type: 'varchar', length: 20 })
  autoStatusAtOverride: string;

  @Column({ name: 'criterion_version', type: 'int' })
  criterionVersion: number;

  /** Control de edición simultánea: sube en cada cambio. */
  @Column({ type: 'int', default: 1 })
  version: number;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;
}

/** Historial inalterable de ajustes; `toStatus = null` = volver a automático. */
@Entity({ name: 'farm_criterion_override_events' })
export class FarmCriterionOverrideEvent {
  @PrimaryGeneratedColumn('uuid', { name: 'event_id' })
  eventId: string;

  @Column({ name: 'farm_id', type: 'uuid' })
  farmId: string;

  @Column({ name: 'criterion_id', type: 'uuid' })
  criterionId: string;

  @Column({ name: 'from_status', type: 'varchar', length: 20, nullable: true })
  fromStatus: OverrideStatus | null;

  @Column({ name: 'to_status', type: 'varchar', length: 20, nullable: true })
  toStatus: OverrideStatus | null;

  @Column({ type: 'text' })
  reason: string;

  @Column({ name: 'auto_status', type: 'varchar', length: 20 })
  autoStatus: string;

  @Column({ name: 'criterion_version', type: 'int' })
  criterionVersion: number;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId: string | null;

  @Column({ name: 'user_name', type: 'varchar', length: 255 })
  userName: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}
