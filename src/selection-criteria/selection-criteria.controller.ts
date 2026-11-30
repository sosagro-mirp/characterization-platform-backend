import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { JwtOnly } from '../auth/decorators/jwt-only.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { ROLES } from '../auth/constants';
import { CriteriaMatrixService } from './criteria-matrix.service';
import { CriterionOverridesService } from './criterion-overrides.service';
import {
  CriterionDefinitionDto,
  ExportCriteriaDto,
  ListCriteriaQueryDto,
  OverrideHistoryQueryDto,
  ReorderCriteriaDto,
  SetOverrideDto,
  UpdateCriterionDto,
} from './dto/criterion.dto';
import { SelectionCriteriaExportService } from './selection-criteria-export.service';
import { SelectionCriteriaService } from './selection-criteria.service';

// Spec 113 — criterios de preselección y selección. ADMIN y RESEARCHER;
// POLLSTER 403. Toda escritura es @JwtOnly: la API key (MCP) solo lee.
// No existe borrado de criterios: solo archivar y restaurar.

@ApiTags('Selection criteria')
@ApiBearerAuth()
@Roles(ROLES.ADMIN, ROLES.RESEARCHER)
@Controller('selection-criteria')
export class SelectionCriteriaController {
  constructor(
    private readonly criteria: SelectionCriteriaService,
    private readonly matrix: CriteriaMatrixService,
    private readonly overrides: CriterionOverridesService,
    private readonly exporter: SelectionCriteriaExportService,
  ) {}

  // Las rutas fijas van antes de `:id` para que no las capture.
  @Get('matrix')
  @ApiOperation({
    summary:
      'Matriz finca × criterio con automático, ajuste, efectivo y resumen por fase',
  })
  async getMatrix(@Req() req: { apiKey?: unknown }) {
    const m = await this.matrix.matrix();
    return req.apiKey ? this.matrix.redactSensitive(m) : m;
  }

  @Get('matrix/:farmId')
  @ApiOperation({ summary: 'Matriz de una finca, con detalle por condición' })
  async getFarmMatrix(
    @Param('farmId', new ParseUUIDPipe()) farmId: string,
    @Req() req: { apiKey?: unknown },
  ) {
    const m = await this.matrix.farm(farmId);
    return req.apiKey ? this.matrix.redactSensitive(m) : m;
  }

  @Get('fields')
  @ApiOperation({
    summary:
      'Campos de la ficha que un criterio puede evaluar, con operadores y valores',
  })
  fields() {
    return this.criteria.fields();
  }

  @Get('overrides/:farmId/history')
  @ApiOperation({
    summary: 'Historial de ajustes manuales, del más reciente al más antiguo',
  })
  overrideHistory(
    @Param('farmId', new ParseUUIDPipe()) farmId: string,
    @Query() query: OverrideHistoryQueryDto,
  ) {
    return this.overrides.history(farmId, query.criterionId);
  }

  @Post('export')
  @JwtOnly()
  @Header(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  )
  @ApiOperation({
    summary:
      'Excel de criterios de las fincas filtradas; registra la exportación',
  })
  async export(
    @Body() dto: ExportCriteriaDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const { buffer } = await this.exporter.export(
      dto.farmIds,
      dto.filters ?? {},
      { userId: user.userId, email: user.email },
    );
    return new StreamableFile(buffer);
  }

  @Get()
  @ApiOperation({ summary: 'Catálogo de criterios con condiciones y avisos' })
  list(@Query() query: ListCriteriaQueryDto) {
    return this.criteria.list(query.includeArchived === true);
  }

  @Post()
  @JwtOnly()
  @ApiOperation({ summary: 'Crea un criterio (versión 1); 400 por validación' })
  create(
    @Body() dto: CriterionDefinitionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.criteria.create(dto, { userId: user.userId });
  }

  // Antes de `PUT :id` para que no la capture.
  @Put('order')
  @JwtOnly()
  @ApiOperation({
    summary: 'Reordena los criterios; no crea versión ni desactualiza ajustes',
  })
  reorder(
    @Body() dto: ReorderCriteriaDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.criteria.reorder(dto.criterionIds, { userId: user.userId });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Detalle de un criterio' })
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.criteria.get(id);
  }

  @Get(':id/revisions')
  @ApiOperation({ summary: 'Historial inalterable de la definición' })
  revisions(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.criteria.revisions(id);
  }

  @Put(':id')
  @JwtOnly()
  @ApiOperation({
    summary: 'Reemplaza la definición (sube la versión; 409 si cambió)',
  })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateCriterionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.criteria.update(id, dto, { userId: user.userId });
  }

  @Post(':id/archive')
  @JwtOnly()
  @HttpCode(200)
  @ApiOperation({ summary: 'Archiva el criterio: deja de evaluarse' })
  archive(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.criteria.archive(id, { userId: user.userId });
  }

  @Post(':id/restore')
  @JwtOnly()
  @HttpCode(200)
  @ApiOperation({ summary: 'Restaura un criterio archivado' })
  restore(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.criteria.restore(id, { userId: user.userId });
  }

  @Put(':criterionId/overrides/:farmId')
  @JwtOnly()
  @ApiOperation({
    summary:
      'Ajuste manual con motivo (status null = volver a automático); 409 por versión',
  })
  setOverride(
    @Param('criterionId', new ParseUUIDPipe()) criterionId: string,
    @Param('farmId', new ParseUUIDPipe()) farmId: string,
    @Body() dto: SetOverrideDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.overrides.set(criterionId, farmId, dto, {
      userId: user.userId,
    });
  }
}
