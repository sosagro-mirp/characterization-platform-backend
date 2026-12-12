import { Body, Controller, ParseArrayPipe, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { ROLES } from '../auth/constants';
import { CreateResponseDto } from './dto/create-response.dto';
import { ResponsesService } from './responses.service';

@ApiTags('Responses')
@ApiBearerAuth()
@Roles(ROLES.ADMIN, ROLES.RESEARCHER, ROLES.POLLSTER)
@Controller('responses')
export class ResponsesController {
  constructor(private readonly responsesService: ResponsesService) {}

  @Post()
  @ApiOperation({
    summary: 'Crear respuesta individual',
    description:
      'Solo da de alta la respuesta de una pregunta que aún no tiene respuesta en la encuesta ' +
      '(spec 119). Un reenvío con el mismo adjunto devuelve la fila existente. Un POLLSTER ' +
      'solo escribe en sus encuestas o en las que no tienen dueño.',
  })
  @ApiResponse({
    status: 201,
    description: 'Respuesta creada, o la existente si es un reenvío idéntico.',
  })
  @ApiResponse({
    status: 400,
    description:
      'Datos inválidos, o `code`: QUESTION_NOT_IN_SURVEY, ATTACHMENT_MISMATCH, ' +
      'ATTACHMENT_ALREADY_LINKED o PUBLIC_SURVEY_NOT_WRITABLE.',
  })
  @ApiResponse({
    status: 404,
    description:
      'Encuesta (o ajena para un POLLSTER) o pregunta no encontrada.',
  })
  @ApiResponse({
    status: 409,
    description:
      'RESPONSE_ALREADY_EXISTS: la pregunta ya tiene otra respuesta.',
  })
  create(
    @Body() createResponseDto: CreateResponseDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.responsesService.create(createResponseDto, user);
  }

  @Post('batch')
  @ApiOperation({
    summary: 'Enviar respuestas en lote',
    description:
      'Envía todas las respuestas de una sesión de encuesta en una sola transacción DB. ' +
      'Endpoint crítico del flujo de encuesta — se llama al finalizar el cuestionario.',
  })
  @ApiResponse({
    status: 201,
    description: 'Respuestas guardadas exitosamente.',
  })
  @ApiResponse({
    status: 400,
    description:
      'Datos inválidos, o `code`: QUESTION_NOT_IN_SURVEY, ATTACHMENT_MISMATCH, ' +
      'ATTACHMENT_ALREADY_LINKED o PUBLIC_SURVEY_NOT_WRITABLE.',
  })
  @ApiResponse({
    status: 404,
    description:
      'Encuesta (o ajena para un POLLSTER, spec 119) o pregunta no encontrada.',
  })
  createMany(
    @Body(new ParseArrayPipe({ items: CreateResponseDto }))
    createResponseDtos: CreateResponseDto[],
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.responsesService.createMany(createResponseDtos, user);
  }
}
