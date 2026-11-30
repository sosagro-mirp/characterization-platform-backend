import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';

export class UpdateQuestionDto {
  @ApiPropertyOptional({
    example: '¿Cuántos años lleva cultivando?',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  text?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  typeId?: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isRequired?: boolean;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isSelectionCriteria?: boolean;

  /** Spec 113 (D113-6) — dato sensible: el MCP solo da conteos de sus criterios. */
  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isSensitive?: boolean;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isKeyQuestion?: boolean;

  @ApiPropertyOptional({ example: 2, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  order?: number;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  conditionQuestionId?: string | null;

  @ApiPropertyOptional({ example: 'si', maxLength: 50 })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  conditionValue?: string | null;

  /** Spec 97 — clave del catálogo `GET /system-fields`; `null` quita el destino. */
  @ApiPropertyOptional({ example: 'farmer.name', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  systemField?: string | null;

  /**
   * Spec 84 — mueve la pregunta a otra sección, siempre dentro del mismo
   * instrumento. Al mover, la pregunta pasa al final de la sección destino
   * (se ignora `order` de este mismo body si ambos vienen juntos).
   */
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  targetSectionId?: string;

  /** Spec 97 — escala Likert invertida (puntaje = 6 - valor). */
  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isInvertedScale?: boolean;

  /** Spec 97 — ítem de la vista «Demanda digital» del dashboard. */
  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isDigitalDemandItem?: boolean;
}
