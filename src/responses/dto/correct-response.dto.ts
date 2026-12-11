import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export const CORRECTION_REASON_MIN = 10;
export const CORRECTION_REASON_MAX = 500;

/**
 * Spec 118 — cuerpo de `PATCH /surveys/:surveyId/responses/:questionId`.
 * Los campos de valor son los mismos del batch; cuáles se piden depende del
 * tipo de la pregunta y lo valida el servicio (`INVALID_CORRECTION_VALUE`).
 */
export class CorrectResponseDto {
  @ApiPropertyOptional({ description: 'open_text, o el texto de «Otros»' })
  @IsOptional()
  @IsString()
  textValue?: string;

  @ApiPropertyOptional({ description: 'numeric y numeric_with_unit' })
  @IsOptional()
  @IsNumber()
  numericValue?: number;

  @ApiPropertyOptional({ description: 'yes_no' })
  @IsOptional()
  @IsBoolean()
  booleanValue?: boolean;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'single_choice, likert, compliance; la unidad en numeric_with_unit',
  })
  @IsOptional()
  @IsUUID()
  optionId?: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'multiple_choice (al menos una)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  optionIds?: string[];

  @ApiProperty({
    minLength: CORRECTION_REASON_MIN,
    maxLength: CORRECTION_REASON_MAX,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(CORRECTION_REASON_MIN)
  @MaxLength(CORRECTION_REASON_MAX)
  reason: string;

  @ApiProperty({
    minimum: 0,
    description: 'Revisión leída de GET /surveys/:id/responses',
  })
  @IsInt()
  @Min(0)
  expectedRevision: number;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  changeRequestId?: string;
}
