import { OptionQuestion } from 'src/options-question/entities/option-question.entity';
import { Response } from 'src/responses/entities/response.entity';
import { Section } from 'src/sections/entities/section.entity';
import { TypeOfQuestion } from 'src/types-of-questions/entities/type-of-question.entity';
import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity({ name: 'questions' })
export class Question {
  @PrimaryGeneratedColumn('uuid', {
    name: 'question_id',
  })
  questionId: string;

  @ManyToOne(
    () => Section,
    (section: Section): Question[] => section.questions,
    {
      nullable: false,
      onDelete: 'CASCADE',
    },
  )
  @JoinColumn({
    name: 'section_id',
    referencedColumnName: 'sectionId',
  })
  section: Section;

  @Column({
    type: 'varchar',
    length: 255,
    nullable: false,
  })
  text: string;

  @ManyToOne(() => TypeOfQuestion, {
    nullable: false,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({
    name: 'type_id',
    referencedColumnName: 'typeId',
  })
  type: TypeOfQuestion;

  @Column({
    name: 'is_required',
    type: 'boolean',
    nullable: false,
  })
  isRequired: boolean;

  @Column({
    name: 'is_selection_criteria',
    type: 'boolean',
    nullable: false,
    default: false,
  })
  isSelectionCriteria: boolean;

  /**
   * Spec 113 (D113-6) — dato sensible (p. ej. pertenencia étnica). Un criterio
   * que usa una pregunta sensible es sensible: el MCP solo da conteos.
   */
  @Column({
    name: 'is_sensitive',
    type: 'boolean',
    nullable: false,
    default: false,
  })
  isSensitive: boolean;

  @Column({
    name: 'is_key_question',
    type: 'boolean',
    nullable: false,
    default: false,
  })
  isKeyQuestion: boolean;

  @Column({
    name: 'order',
    type: 'integer',
    nullable: false,
  })
  order: number;

  @Column({
    name: 'system_field',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  systemField?: string;

  /**
   * Spec 97 (D-H4-7) — la escala Likert está invertida (puntaje = 6 - valor).
   * Antes viajaba como `system_field = 'inverted:*'`.
   */
  @Column({
    name: 'is_inverted_scale',
    type: 'boolean',
    nullable: false,
    default: false,
  })
  isInvertedScale: boolean;

  /**
   * Spec 97 (D-H4-6) — ítem de la vista «Demanda digital» del dashboard.
   * Antes viajaba como `system_field = 'Pregunta estratégica de
   * caracterización tecnológica'`.
   */
  @Column({
    name: 'is_digital_demand_item',
    type: 'boolean',
    nullable: false,
    default: false,
  })
  isDigitalDemandItem: boolean;

  @ManyToOne(() => Question, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'condition_question_id' })
  conditionQuestion?: Question | null;

  @Column({
    name: 'condition_value',
    type: 'varchar',
    length: 50,
    nullable: true,
  })
  conditionValue?: string | null;

  // Spec 84 — "editar en sitio + archivar": NULL = visible; con fecha, la
  // pregunta deja de aparecer en render/formulario público/caché móvil pero
  // sus respuestas se conservan. Nunca se borra una pregunta con respuestas.
  @Column({
    name: 'archived_at',
    type: 'timestamp',
    nullable: true,
  })
  archivedAt?: Date | null;

  @OneToMany(
    () => Response,
    (response: Response): Question => response.question,
  )
  responses: Response[];

  @OneToMany(
    () => OptionQuestion,
    (option: OptionQuestion): Question => option.question,
  )
  options: OptionQuestion[];

  @CreateDateColumn({
    name: 'created_at',
    type: 'timestamp',
    default: () => 'CURRENT_TIMESTAMP',
  })
  createdAt: Date;

  @UpdateDateColumn({
    name: 'updated_at',
    type: 'timestamp',
    default: () => 'CURRENT_TIMESTAMP',
  })
  updatedAt: Date;
}
