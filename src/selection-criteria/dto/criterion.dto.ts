import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CONDITION_QUANTIFIERS,
  CONDITION_SOURCES,
  CRITERION_COMBINATIONS,
  CRITERION_KINDS,
  CRITERION_PHASES,
  CRITERION_WEIGHTS,
} from '../entities/selection-criterion.entity';
import type {
  ConditionQuantifier,
  ConditionSource,
  CriterionCombination,
  CriterionKind,
  CriterionPhase,
  CriterionWeight,
} from '../entities/selection-criterion.entity';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/**
 * Condición sobre una o varias preguntas equivalentes, todas del mismo tipo.
 * La compatibilidad del operador con el tipo, que las opciones pertenezcan a
 * las preguntas y `value ≤ valueTo` se validan en el servicio (400).
 */
export class CriterionConditionDto {
  /** Fuente de la condición (spec 115); sin ella, `question`. */
  @ApiPropertyOptional({ enum: CONDITION_SOURCES, default: 'question' })
  @IsOptional()
  @IsIn(CONDITION_SOURCES)
  source?: ConditionSource;

  /** Campo de la ficha (spec 115); obligatorio con `source = 'field'`. */
  @ApiPropertyOptional({ example: 'farm.department' })
  @IsOptional()
  @IsString()
  field?: string | null;

  /** Valores de catálogo (departamentos, municipios, cultivos) de un campo de la ficha. */
  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  catalogIds?: string[] | null;

  /** Obligatoria con `source = 'question'` (el servicio lo exige; `[]` equivale a ausente). */
  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  questionIds?: string[] | null;

  @ApiProperty({
    example: 'gte',
    description:
      'in, not_in, includes_any, includes_all, excludes_all, gt, gte, lt, lte, eq, between, is_true, is_false, answered',
  })
  @IsString()
  @IsNotEmpty()
  operator: string;

  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  optionIds?: string[];

  /** Obligatoria con `numeric_with_unit`: unidades aceptadas (otras de la misma dimensión se convierten). */
  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  unitOptionIds?: string[];

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsNumber()
  value?: number | null;

  @ApiPropertyOptional({ example: 5 })
  @IsOptional()
  @IsNumber()
  valueTo?: number | null;

  @ApiPropertyOptional({ enum: CONDITION_QUANTIFIERS, default: 'any' })
  @IsOptional()
  @IsIn(CONDITION_QUANTIFIERS)
  quantifier?: ConditionQuantifier;
}

export class CriterionDefinitionDto {
  @ApiProperty({ maxLength: 255 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  description?: string | null;

  @ApiProperty({ enum: CRITERION_PHASES })
  @IsIn(CRITERION_PHASES)
  phase: CriterionPhase;

  @ApiProperty({ enum: CRITERION_KINDS })
  @IsIn(CRITERION_KINDS)
  kind: CriterionKind;

  /** Un criterio de exclusión siempre es obligatorio (exclusión + deseable → 400). */
  @ApiProperty({ enum: CRITERION_WEIGHTS })
  @IsIn(CRITERION_WEIGHTS)
  weight: CriterionWeight;

  @ApiPropertyOptional({ enum: CRITERION_COMBINATIONS, default: 'all' })
  @IsOptional()
  @IsIn(CRITERION_COMBINATIONS)
  combination?: CriterionCombination;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  /** Vacío = todos los departamentos. */
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @IsUUID('all', { each: true })
  departmentIds: string[];

  /** Vacío = todos los cultivos (`types_of_crops`). */
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @IsUUID('all', { each: true })
  cropIds: string[];

  @ApiProperty({ type: [CriterionConditionDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CriterionConditionDto)
  conditions: CriterionConditionDto[];
}

export class UpdateCriterionDto extends CriterionDefinitionDto {
  /** Versión que la persona vio al abrir el editor; 409 si cambió. */
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion: number;
}

/** Orden de los criterios (todos o parte); no crea versión ni revisión. */
export class ReorderCriteriaDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('all', { each: true })
  criterionIds: string[];
}

export class SetOverrideDto {
  /** Resultado efectivo; `null` = volver a automático. */
  @ApiProperty({
    enum: ['cumple', 'parcial', 'no_cumple', 'no_aplica'],
    nullable: true,
  })
  // Obligatorio: `null` es explícito (volver a automático); sin el campo → 400.
  @IsIn(['cumple', 'parcial', 'no_cumple', 'no_aplica', null])
  status: 'cumple' | 'parcial' | 'no_cumple' | 'no_aplica' | null;

  /** Obligatorio en todo cambio; un texto solo de espacios no cuenta. */
  @ApiProperty()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  reason: string;

  /** Versión del ajuste vigente que se vio (0 = sin ajuste). */
  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  expectedVersion: number;
}

export class ExportCriteriaDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @IsUUID('all', { each: true })
  farmIds: string[];

  /** Filtros de la vista, tal cual, para el registro y la hoja Metadatos. */
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  filters?: Record<string, unknown>;
}

export class ListCriteriaQueryDto {
  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @Transform(
    ({ value }: { value: unknown }) => value === true || value === 'true',
  )
  includeArchived?: boolean;
}

export class OverrideHistoryQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  criterionId?: string;
}

// ── Spec 116 — borradores ────────────────────────────────────────────────

/** Definición de un borrador: la del 115 sin `sortOrder` (el orden no se propone). */
export class DraftDefinitionDto extends OmitType(CriterionDefinitionDto, [
  'sortOrder',
] as const) {}

export const DRAFT_STATUS_VALUES = ['open', 'published', 'discarded'] as const;

export class CreateDraftDto {
  /** Criterio que se quiere editar; sin él, el borrador es de un criterio nuevo. */
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  criterionId?: string;

  @ApiProperty({ type: DraftDefinitionDto })
  @IsObject()
  @ValidateNested()
  @Type(() => DraftDefinitionDto)
  definition: DraftDefinitionDto;

  /** Por qué se propone; texto plano, máximo 1000 caracteres. */
  @ApiPropertyOptional({ maxLength: 1000, nullable: true })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}

export class UpdateDraftDto {
  @ApiProperty({ type: DraftDefinitionDto })
  @IsObject()
  @ValidateNested()
  @Type(() => DraftDefinitionDto)
  definition: DraftDefinitionDto;

  /** Sin `note` se conserva; con `null` se quita. */
  @ApiPropertyOptional({ maxLength: 1000, nullable: true })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  note?: string | null;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion: number;
}

export class DraftActionDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion: number;
}

export class ListDraftsQueryDto {
  @ApiPropertyOptional({ enum: DRAFT_STATUS_VALUES, default: 'open' })
  @IsOptional()
  @IsIn(DRAFT_STATUS_VALUES)
  status?: (typeof DRAFT_STATUS_VALUES)[number];
}
