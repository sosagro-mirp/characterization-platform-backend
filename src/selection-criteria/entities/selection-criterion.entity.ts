import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

// Spec 113 — catálogo de criterios de preselección y selección. El esquema lo
// crea la migración `Spec113SelectionCriteria` (CHECK, FK e índices); estas
// entidades lo describen para `schema:sync` y para tipar. El servicio usa SQL.

export const CRITERION_PHASES = ['preselection', 'selection'] as const;
export const CRITERION_KINDS = ['inclusion', 'exclusion'] as const;
export const CRITERION_WEIGHTS = ['mandatory', 'desirable'] as const;
export const CRITERION_COMBINATIONS = [
  'all',
  'any',
  'any_known',
  'fallback',
] as const;
export const CONDITION_QUANTIFIERS = ['any', 'all'] as const;
export const CONDITION_SOURCES = ['question', 'field'] as const;

export type CriterionPhase = (typeof CRITERION_PHASES)[number];
export type CriterionKind = (typeof CRITERION_KINDS)[number];
export type CriterionWeight = (typeof CRITERION_WEIGHTS)[number];
export type CriterionCombination = (typeof CRITERION_COMBINATIONS)[number];
export type ConditionQuantifier = (typeof CONDITION_QUANTIFIERS)[number];
export type ConditionSource = (typeof CONDITION_SOURCES)[number];

@Entity({ name: 'selection_criteria' })
export class SelectionCriterion {
  @PrimaryGeneratedColumn('uuid', { name: 'criterion_id' })
  criterionId: string;

  @Column({ type: 'varchar', length: 255 })
  name: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'varchar', length: 20 })
  phase: CriterionPhase;

  @Column({ type: 'varchar', length: 20 })
  kind: CriterionKind;

  @Column({ type: 'varchar', length: 20 })
  weight: CriterionWeight;

  @Column({ type: 'varchar', length: 10, default: 'all' })
  combination: CriterionCombination;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder: number;

  /** Sube en cada edición, archivado o restauración (cada una deja revisión). */
  @Column({ type: 'int', default: 1 })
  version: number;

  /**
   * Sube solo cuando cambia la definición (no al archivar ni restaurar). Un
   * ajuste manual queda desactualizado contra esta versión.
   */
  @Column({ name: 'definition_version', type: 'int', default: 1 })
  definitionVersion: number;

  /** Spec 116 (D116-9): alguna vez su definición usó un dato sensible. */
  @Column({ name: 'ever_sensitive', type: 'boolean', default: false })
  everSensitive: boolean;

  @Column({ name: 'archived_at', type: 'timestamp', nullable: true })
  archivedAt: Date | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;
}

/** Ámbito por departamento; sin filas = todos. */
@Entity({ name: 'selection_criterion_departments' })
export class SelectionCriterionDepartment {
  @PrimaryColumn('uuid', { name: 'criterion_id' })
  criterionId: string;

  @PrimaryColumn('uuid', { name: 'department_id' })
  departmentId: string;
}

/** Ámbito por cultivo (`types_of_crops`); sin filas = todos. */
@Entity({ name: 'selection_criterion_crops' })
export class SelectionCriterionCrop {
  @PrimaryColumn('uuid', { name: 'criterion_id' })
  criterionId: string;

  @PrimaryColumn('uuid', { name: 'crop_id' })
  cropId: string;
}

@Entity({ name: 'selection_criterion_conditions' })
export class SelectionCriterionCondition {
  @PrimaryGeneratedColumn('uuid', { name: 'condition_id' })
  conditionId: string;

  @Column({ name: 'criterion_id', type: 'uuid' })
  criterionId: string;

  /** Spec 115: `question` (respuestas) o `field` (campo de la ficha). */
  @Column({ type: 'varchar', length: 10, default: 'question' })
  source: ConditionSource;

  /** Spec 115: no nulo si y solo si `source = 'field'`. */
  @Column({ type: 'varchar', length: 30, nullable: true })
  field: string | null;

  /** Spec 115: valores de catálogo (departamentos, municipios, cultivos). */
  @Column({
    name: 'catalog_ids',
    type: 'uuid',
    array: true,
    default: () => `'{}'`,
  })
  catalogIds: string[];

  @Column({ type: 'varchar', length: 20 })
  operator: string;

  @Column({
    name: 'option_ids',
    type: 'uuid',
    array: true,
    default: () => `'{}'`,
  })
  optionIds: string[];

  @Column({
    name: 'unit_option_ids',
    type: 'uuid',
    array: true,
    default: () => `'{}'`,
  })
  unitOptionIds: string[];

  @Column({ type: 'double precision', nullable: true })
  value: number | null;

  @Column({ name: 'value_to', type: 'double precision', nullable: true })
  valueTo: number | null;

  @Column({ type: 'varchar', length: 10, default: 'any' })
  quantifier: ConditionQuantifier;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder: number;
}

/** Preguntas equivalentes de una condición; la FK a `questions` es RESTRICT. */
@Entity({ name: 'selection_criterion_condition_questions' })
export class SelectionCriterionConditionQuestion {
  @PrimaryColumn('uuid', { name: 'condition_id' })
  conditionId: string;

  @PrimaryColumn('uuid', { name: 'question_id' })
  questionId: string;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder: number;
}

/** Historial inalterable de la definición: no hay endpoints que lo editen. */
@Entity({ name: 'selection_criterion_revisions' })
export class SelectionCriterionRevision {
  @PrimaryGeneratedColumn('uuid', { name: 'revision_id' })
  revisionId: string;

  @Column({ name: 'criterion_id', type: 'uuid' })
  criterionId: string;

  @Column({ type: 'int' })
  version: number;

  @Column({ type: 'jsonb' })
  definition: unknown;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId: string | null;

  @Column({ name: 'user_name', type: 'varchar', length: 255 })
  userName: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}
