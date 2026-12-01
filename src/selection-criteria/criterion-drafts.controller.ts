import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ROLES } from '../auth/constants';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { JwtOnly } from '../auth/decorators/jwt-only.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { CriterionDraftsService } from './criterion-drafts.service';
import type { DraftRequester } from './criterion-drafts.service';
import {
  CreateDraftDto,
  DraftActionDto,
  ListDraftsQueryDto,
  UpdateDraftDto,
} from './dto/criterion.dto';

// Spec 116 — borradores de criterios. ADMIN y RESEARCHER. Una API key con
// scope `write` crea y edita (solo los suyos); publicar y descartar son
// @JwtOnly. Este controlador se registra ANTES que el de criterios para que
// `GET :id` no capture `drafts`.

@ApiTags('Selection criteria drafts')
@ApiBearerAuth()
@Roles(ROLES.ADMIN, ROLES.RESEARCHER)
@Controller('selection-criteria/drafts')
export class CriterionDraftsController {
  constructor(private readonly drafts: CriterionDraftsService) {}

  /** El origen sale de `request.apiKey`, que solo pone `ApiKeyAuthGuard` (D116-6). */
  private who(
    user: AuthenticatedUser,
    req: { apiKey?: unknown },
  ): DraftRequester {
    return {
      actor: { userId: user.userId },
      origin: req.apiKey ? 'api_key' : 'user',
    };
  }

  @Get()
  @ApiOperation({
    summary:
      'Lista borradores (por defecto, abiertos), del más reciente al más antiguo',
  })
  list(@Query() query: ListDraftsQueryDto) {
    return this.drafts.list(query.status);
  }

  @Get(':draftId')
  @ApiOperation({ summary: 'Detalle de un borrador' })
  get(@Param('draftId', new ParseUUIDPipe()) draftId: string) {
    return this.drafts.get(draftId);
  }

  @Post()
  @ApiOperation({
    summary:
      'Crea un borrador (criterio nuevo o cambios a uno existente); no se aplica',
  })
  create(
    @Body() dto: CreateDraftDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: { apiKey?: unknown },
  ) {
    return this.drafts.create(dto, this.who(user, req));
  }

  @Put(':draftId')
  @ApiOperation({
    summary: 'Reemplaza la definición de un borrador abierto (409 si cambió)',
  })
  update(
    @Param('draftId', new ParseUUIDPipe()) draftId: string,
    @Body() dto: UpdateDraftDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: { apiKey?: unknown },
  ) {
    return this.drafts.update(draftId, dto, this.who(user, req));
  }

  @Post(':draftId/publish')
  @JwtOnly()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Publica el borrador: crea el criterio o su versión siguiente (cambia la evaluación de todas las fincas)',
  })
  publish(
    @Param('draftId', new ParseUUIDPipe()) draftId: string,
    @Body() dto: DraftActionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.drafts.publish(draftId, dto.expectedVersion, {
      userId: user.userId,
    });
  }

  @Post(':draftId/discard')
  @JwtOnly()
  @HttpCode(200)
  @ApiOperation({ summary: 'Descarta el borrador (queda en el historial)' })
  discard(
    @Param('draftId', new ParseUUIDPipe()) draftId: string,
    @Body() dto: DraftActionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.drafts.discard(draftId, dto.expectedVersion, {
      userId: user.userId,
    });
  }
}
