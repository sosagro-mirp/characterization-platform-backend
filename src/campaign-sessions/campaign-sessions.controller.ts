import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { ROLES } from '../auth/constants';
import { LegacyCampaignUsageInterceptor } from '../campaigns/legacy-campaign-usage.interceptor';
import { campaignsRetired } from '../campaigns/campaigns-retired';
import { CampaignSessionsService } from './campaign-sessions.service';
import { CreateCampaignSessionDto } from './dto/create-campaign-session.dto';

@ApiTags('Campaign Sessions')
@UseInterceptors(LegacyCampaignUsageInterceptor)
@ApiBearerAuth()
@Roles(ROLES.ADMIN, ROLES.RESEARCHER, ROLES.POLLSTER)
@Controller('campaign-sessions')
export class CampaignSessionsController {
  constructor(private readonly sessionsService: CampaignSessionsService) {}

  // Spec 104 (DH8-13) — se sigue aceptando hasta la etapa C: la sync móvil
  // registra con él las sesiones creadas sin conexión antes del retiro.
  @Post()
  @ApiOperation({ deprecated: true, summary: 'Iniciar sesión de campaña' })
  @ApiResponse({ status: 201, description: 'Sesión creada.' })
  create(
    @Body() dto: CreateCampaignSessionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.sessionsService.create({ ...dto, userId: user.userId });
  }

  @Get('last-farmer')
  @ApiOperation({
    deprecated: true,
    summary: 'Último agricultor encuestado por el usuario autenticado',
    description:
      'Retorna el farmer vinculado a la sesión más reciente del usuario que tenga farmer asignado, o null si no existe.',
  })
  @ApiResponse({
    status: 410,
    description: 'CAMPAIGNS_RETIRED (spec 104, etapa B).',
  })
  getLastFarmer() {
    // Spec 104 (etapa B) — la captura por campañas se cerró.
    throw campaignsRetired();
  }

  @Get(':id')
  @ApiOperation({
    deprecated: true,
    summary: 'Detalle de sesión con surveys aplicados',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.sessionsService.findOne(id);
  }

  @Get(':id/next-step')
  @ApiOperation({
    deprecated: true,
    summary: 'Calcular próximo paso de la campaña',
    description:
      'Evalúa condiciones contra respuestas previas y retorna el paso ' +
      'siguiente o null si la campaña terminó.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({
    status: 410,
    description: 'CAMPAIGNS_RETIRED (spec 104, etapa B).',
  })
  getNextStep() {
    // Spec 104 (etapa B) — sin parámetros: responde 410 antes de validar.
    throw campaignsRetired();
  }

  @Patch(':id/sync')
  @ApiOperation({
    deprecated: true,
    summary: 'Marcar sesión como sincronizada',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  markAsSynchronized(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.sessionsService.markAsSynchronized(id);
  }

  @Delete(':id')
  @Roles(ROLES.ADMIN)
  @HttpCode(204)
  @ApiOperation({
    deprecated: true,
    summary: 'Eliminar sesión de campaña sin encuestas asociadas',
    description:
      'Acotado a sesiones sin surveys: existe para poder limpiar sesiones ' +
      'vacías creadas al abandonar la pre-encuesta (ver spec 50), no para ' +
      'borrar datos de campo.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Sesión eliminada.' })
  @ApiResponse({ status: 404, description: 'Sesión no encontrada.' })
  @ApiResponse({
    status: 409,
    description: 'La sesión tiene encuestas asociadas y no puede borrarse.',
  })
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.sessionsService.remove(id);
  }
}
