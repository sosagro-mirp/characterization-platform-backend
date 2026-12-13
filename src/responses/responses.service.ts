import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { OptionQuestion } from 'src/options-question/entities/option-question.entity';
import { Question } from 'src/questions/entities/question.entity';
import { Survey } from 'src/surveys/entities/survey.entity';
import {
  MediaAttachment,
  MediaAttachmentStatus,
} from 'src/media-attachments/entities/media-attachment.entity';
import { checkNumericWithUnit, checkOptionBelongs } from './answer-validation';
import { CreateResponseDto } from './dto/create-response.dto';
import { Response } from './entities/response.entity';
import { resolveOtherAnswer } from './other-option';
import { FarmerExtractionService } from '../farmer-extraction/farmer-extraction.service';
import {
  WRITE_CODES,
  type Writer,
  attachmentProblem,
  canWriteSurvey,
  decideSingleCreate,
  membershipMode,
  responseAlreadyExists,
  writeBadRequest,
} from './response-write-rules';

@Injectable()
export class ResponsesService {
  private readonly logger = new Logger(ResponsesService.name);

  constructor(
    @InjectRepository(Response)
    private readonly responsesRepository: Repository<Response>,
    @InjectRepository(Survey)
    private readonly surveysRepository: Repository<Survey>,
    @InjectRepository(Question)
    private readonly questionsRepository: Repository<Question>,
    @InjectRepository(OptionQuestion)
    private readonly optionsQuestionRepository: Repository<OptionQuestion>,
    @InjectRepository(MediaAttachment)
    private readonly attachmentRepository: Repository<MediaAttachment>,
    private readonly farmerExtraction: FarmerExtractionService,
  ) {}

  async create(
    createResponseDto: CreateResponseDto,
    writer: Writer,
  ): Promise<Response> {
    const { surveyId, questionId, attachmentId } = createResponseDto;

    return await this.responsesRepository.manager.transaction(
      async (manager) => {
        // Spec 119 (D2) — mismo lock que el batch: un reintento simultáneo del
        // individual, o un individual y un batch de la misma encuesta, se
        // serializan y el segundo ve lo que guardó el primero.
        await this.lockSurvey(manager, surveyId);

        const survey = await this.loadWritableSurvey(manager, surveyId, writer);

        const question = await manager.getRepository(Question).findOne({
          where: { questionId },
          relations: { type: true },
        });

        if (!question) {
          throw new NotFoundException('Question not found');
        }

        // D2 — el individual solo da de alta; un reenvío idéntico devuelve la
        // fila que ya existe y cualquier otra respuesta previa es un 409.
        const existing = await manager.getRepository(Response).find({
          where: { survey: { surveyId }, question: { questionId } },
          relations: { attachments: true },
        });
        const decision = decideSingleCreate(
          existing.map((r) => ({
            responseId: r.responseId,
            attachmentIds: (r.attachments ?? []).map((a) => a.attachmentId),
          })),
          attachmentId,
        );
        if (decision.kind === 'conflict') throw responseAlreadyExists();
        if (decision.kind === 'replay') {
          return existing.find((r) => r.responseId === decision.responseId)!;
        }

        await this.checkMembership(manager, surveyId, [questionId]);

        const questionsById = new Map([[question.questionId, question]]);

        let optionsById = new Map<string, OptionQuestion>();

        if (createResponseDto.optionId) {
          const option = await manager.getRepository(OptionQuestion).findOne({
            where: { optionId: createResponseDto.optionId },
            relations: { question: true },
          });

          if (!option) {
            throw new NotFoundException('Option not found');
          }

          optionsById = new Map([[option.optionId, option]]);
        }

        return await this.buildAndSaveResponse(
          createResponseDto,
          survey,
          questionsById,
          optionsById,
          manager,
        );
      },
    );
  }

  async createMany(
    createResponseDtos: CreateResponseDto[],
    writer: Writer,
  ): Promise<Response[]> {
    if (createResponseDtos.length === 0) {
      throw new BadRequestException('At least one response must be provided');
    }

    const surveyIds = [...new Set(createResponseDtos.map((d) => d.surveyId))];
    if (surveyIds.length > 1) {
      throw new BadRequestException(
        'All responses must belong to the same survey',
      );
    }

    const surveyId = surveyIds[0];

    // Spec 84 (hallazgo de la ronda de pruebas, 2026-09-13) — la guarda de
    // idempotencia era un check-then-insert fuera de transacción: dos envíos
    // casi simultáneos del mismo lote (la app móvil lo hizo con un solo toque
    // en "Finalizar") contaban ambos cero respuestas y ambos insertaban, así
    // que cada respuesta quedaba duplicada. No hay índice único que lo
    // impida: una pregunta de selección múltiple admite legítimamente varias
    // filas con el mismo `question_id`.
    //
    // El lock por encuesta serializa los envíos concurrentes y la
    // comprobación se repite dentro de la transacción, ya protegida.
    return await this.responsesRepository.manager.transaction(
      async (manager) => {
        await this.lockSurvey(manager, surveyId);

        // Spec 119 (D1, D7) — dueño y canal antes del corte idempotente: el
        // corte devuelve las respuestas existentes, así que sin esta guarda un
        // POLLSTER leía las de una encuesta ajena enviando un lote cualquiera.
        const survey = await this.loadWritableSurvey(manager, surveyId, writer);

        const existingCount = await manager.getRepository(Response).count({
          where: { survey: { surveyId } },
        });

        if (existingCount > 0) {
          // Spec 95 — un reintento también extrae si el primer intento no llegó
          // a hacerlo (`extraction_status` NULL) o falló (`error`).
          if (
            survey.origin === 'field' &&
            (survey.extractionStatus == null ||
              survey.extractionStatus === 'error')
          ) {
            await this.farmerExtraction.runForBatch(manager, surveyId);
          }
          return manager.getRepository(Response).find({
            where: { survey: { surveyId } },
            relations: { survey: true, question: true, option: true },
          });
        }

        const questionIds = [
          ...new Set(createResponseDtos.map((d) => d.questionId)),
        ];
        const optionIds = [
          ...new Set(
            createResponseDtos
              .map((d) => d.optionId)
              .filter((optionId): optionId is string => !!optionId),
          ),
        ];

        const questions = questionIds.length
          ? await manager.getRepository(Question).find({
              where: { questionId: In(questionIds) },
              relations: { type: true },
            })
          : [];
        const questionsById = new Map(
          questions.map((question) => [question.questionId, question]),
        );

        // D4 — solo sobre las preguntas que existen: una inexistente sigue
        // respondiendo 404 en `buildAndSaveResponse`, como antes.
        await this.checkMembership(manager, surveyId, [
          ...questionsById.keys(),
        ]);

        const options = optionIds.length
          ? await manager.getRepository(OptionQuestion).find({
              where: { optionId: In(optionIds) },
              relations: { question: true },
            })
          : [];
        const optionsById = new Map(
          options.map((option) => [option.optionId, option]),
        );

        const responses: Response[] = [];

        for (const createResponseDto of createResponseDtos) {
          const response = await this.buildAndSaveResponse(
            createResponseDto,
            survey,
            questionsById,
            optionsById,
            manager,
          );
          responses.push(response);
        }

        // Spec 95 (D-H3-C) — el backend extrae al recibir la encuesta: productor,
        // finca y cultivos, bajo un SAVEPOINT. Nunca hace fallar el batch.
        if (survey.origin === 'field') {
          await this.farmerExtraction.runForBatch(manager, surveyId);
        }

        return responses;
      },
    );
  }

  /** Ver `SurveysService.extractFarmer`: cota a la espera del lock. */
  private async lockSurvey(
    manager: EntityManager,
    surveyId: string,
  ): Promise<void> {
    await manager.query("SET LOCAL lock_timeout = '10s'");
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `responses-batch:${surveyId}`,
    ]);
  }

  /**
   * Spec 119 (D1, D5) — la encuesta existe, quien escribe puede hacerlo y no
   * es del canal público. Una ajena responde igual que una inexistente.
   */
  private async loadWritableSurvey(
    manager: EntityManager,
    surveyId: string,
    writer: Writer,
  ): Promise<Survey> {
    const survey = await manager.getRepository(Survey).findOne({
      where: { surveyId },
      relations: { user: true },
    });
    if (!survey || !canWriteSurvey(writer, survey.user?.userId)) {
      throw new NotFoundException('Survey not found');
    }
    if (survey.origin === 'public') {
      throw writeBadRequest(
        WRITE_CODES.PUBLIC_SURVEY_NOT_WRITABLE,
        'Las encuestas del canal público no reciben respuestas por esta vía.',
      );
    }
    // El dueño solo sirve para la regla: no viaja en el cuerpo de las
    // respuestas que cuelgan de esta encuesta (auditoría 149, menor 1).
    survey.user = undefined;
    return survey;
  }

  /**
   * Spec 119 (D4) — cada pregunta debe estar en un instrumento de la encuesta.
   * En `observe` (por omisión) solo deja constancia en el log; en `enforce`
   * rechaza y la transacción no guarda nada.
   */
  private async checkMembership(
    manager: EntityManager,
    surveyId: string,
    questionIds: string[],
  ): Promise<void> {
    if (questionIds.length === 0) return;
    const rows = await manager.query<{ question_id: string }[]>(
      `SELECT DISTINCT q.question_id
         FROM surveys_instruments si
         JOIN sections s ON s.instrument_id = si.instrument_id
         JOIN questions q ON q.section_id = s.section_id
        WHERE si.survey_id = $1 AND q.question_id = ANY($2::uuid[])`,
      [surveyId, questionIds],
    );
    const inSurvey = new Set(rows.map((r) => r.question_id));
    const outside = questionIds.filter((id) => !inSurvey.has(id));
    if (outside.length === 0) return;

    if (membershipMode() === 'enforce') {
      throw writeBadRequest(
        WRITE_CODES.QUESTION_NOT_IN_SURVEY,
        'La pregunta no pertenece a un instrumento de la encuesta.',
      );
    }
    for (const questionId of outside) {
      this.logger.warn(
        `[spec119] ${WRITE_CODES.QUESTION_NOT_IN_SURVEY} (observe) surveyId=${surveyId} questionId=${questionId}`,
      );
    }
  }

  private async buildAndSaveResponse(
    createResponseDto: CreateResponseDto,
    survey: Survey,
    questionsById: Map<string, Question>,
    optionsById: Map<string, OptionQuestion>,
    manager: EntityManager,
  ): Promise<Response> {
    const {
      questionId,
      optionId,
      textValue,
      numericValue,
      booleanValue,
      attachmentId,
    } = createResponseDto;

    if (
      optionId === undefined &&
      textValue === undefined &&
      numericValue === undefined &&
      booleanValue === undefined &&
      attachmentId === undefined
    ) {
      throw new BadRequestException(
        'At least one response value must be provided',
      );
    }

    const question = questionsById.get(questionId);

    if (!question) {
      throw new NotFoundException('Question not found');
    }

    const unitProblem = checkNumericWithUnit(question, numericValue, optionId);
    if (unitProblem) {
      throw new BadRequestException(unitProblem);
    }

    let option: OptionQuestion | null = null;

    if (optionId) {
      option = optionsById.get(optionId) ?? null;

      if (!option) {
        throw new NotFoundException('Option not found');
      }

      const belongsProblem = checkOptionBelongs(option, question);
      if (belongsProblem) {
        throw new BadRequestException(belongsProblem);
      }
    }

    // Spec 86 — "Otros": texto en la respuesta, normalización de opciones
    // `field` de clientes viejos y validación de longitud.
    const resolved = await resolveOtherAnswer(
      question,
      option,
      textValue,
      manager,
    );

    let attachment: MediaAttachment | null = null;

    if (attachmentId) {
      attachment = await manager.getRepository(MediaAttachment).findOne({
        where: { attachmentId },
        relations: { survey: true, question: true, response: true },
      });

      if (!attachment) {
        throw new NotFoundException('Media attachment not found');
      }

      if (attachment.status !== MediaAttachmentStatus.UPLOADED) {
        throw new BadRequestException(
          'Media attachment has not been confirmed as uploaded',
        );
      }

      // Spec 119 (D3) — antes se reasignaba sin aviso un adjunto de otra
      // encuesta, de otra pregunta o ya ligado a otra respuesta.
      const problem = attachmentProblem(
        {
          surveyId: attachment.survey.surveyId,
          questionId: attachment.question.questionId,
          linkedResponseId: attachment.response?.responseId ?? null,
        },
        { surveyId: survey.surveyId, questionId },
      );
      if (problem === WRITE_CODES.ATTACHMENT_MISMATCH) {
        throw writeBadRequest(
          problem,
          'El adjunto no pertenece a esta encuesta y pregunta.',
        );
      }
      if (problem === WRITE_CODES.ATTACHMENT_ALREADY_LINKED) {
        throw writeBadRequest(
          problem,
          'El adjunto ya está ligado a otra respuesta.',
        );
      }
    }

    const response = manager.getRepository(Response).create({
      survey,
      question,
      option: resolved.option ?? undefined,
      textValue: resolved.textValue,
      numericValue,
      booleanValue,
    });

    const saved = await manager.getRepository(Response).save(response);

    if (attachment) {
      await manager
        .getRepository(MediaAttachment)
        .update({ attachmentId }, { response: saved });
    }

    return saved;
  }
}
