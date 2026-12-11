import {
  Body,
  Controller,
  HttpCode,
  Param,
  Patch,
  ParseUUIDPipe,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ROLES } from '../auth/constants';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { CorrectResponseDto } from './dto/correct-response.dto';
import { ResponseCorrectionsService } from './response-corrections.service';

// Spec 118 — corrección de respuestas ya sincronizadas. ADMIN y RESEARCHER;
// una API key con scope `write` también (el guard de scopes pide `write` para
// PATCH). El POLLSTER pide cambios por una solicitud (spec 32).
@ApiTags('Survey corrections')
@ApiBearerAuth()
@Roles(ROLES.ADMIN, ROLES.RESEARCHER)
@Controller('surveys')
export class SurveyCorrectionsController {
  constructor(private readonly corrections: ResponseCorrectionsService) {}

  @Patch(':surveyId/responses/:questionId')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Corrige la respuesta de una pregunta de una encuesta sincronizada',
    description:
      'Reemplaza la respuesta de UNA pregunta, con motivo obligatorio y ' +
      'concurrencia optimista (`expectedRevision`). Deja un evento inalterable ' +
      'con el valor anterior y el nuevo.',
  })
  @ApiResponse({ status: 200, description: 'Corrección registrada.' })
  @ApiResponse({
    status: 400,
    description:
      'CORRECTION_NOT_ALLOWED, QUESTION_NOT_IN_SURVEY o INVALID_CORRECTION_VALUE.',
  })
  @ApiResponse({
    status: 409,
    description: 'SURVEY_NOT_SUBMITTED o CORRECTION_REVISION_CONFLICT.',
  })
  correct(
    @Param('surveyId', new ParseUUIDPipe()) surveyId: string,
    @Param('questionId', new ParseUUIDPipe()) questionId: string,
    @Body() dto: CorrectResponseDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: { apiKey?: { apiKeyId: string } },
  ) {
    return this.corrections.correct(surveyId, questionId, dto, {
      userId: user.userId,
      apiKeyId: req.apiKey?.apiKeyId ?? null,
    });
  }
}
