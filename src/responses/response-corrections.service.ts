import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In } from 'typeorm';
import { OptionQuestion } from 'src/options-question/entities/option-question.entity';
import { Question } from 'src/questions/entities/question.entity';
import { FarmerExtractionService } from '../farmer-extraction/farmer-extraction.service';
import { checkOptionBelongs } from './answer-validation';
import {
  type CorrectionInput,
  type NormalizedAnswer,
  normalizeAnswer,
  notCorrectableReason,
} from './correction-rules';
import type { CorrectResponseDto } from './dto/correct-response.dto';
import type { CorrectionValue } from './entities/response-correction-event.entity';
import { OTHER_TEXT_MAX_LENGTH } from './other-option';

/** Códigos de error del contrato del spec 118. */
export const CORRECTION_CODES = {
  NOT_ALLOWED: 'CORRECTION_NOT_ALLOWED',
  QUESTION_NOT_IN_SURVEY: 'QUESTION_NOT_IN_SURVEY',
  INVALID_VALUE: 'INVALID_CORRECTION_VALUE',
  NOT_SUBMITTED: 'SURVEY_NOT_SUBMITTED',
  REVISION_CONFLICT: 'CORRECTION_REVISION_CONFLICT',
} as const;

const CHOICE_TYPES = new Set(['single_choice', 'multiple_choice']);

export interface CorrectionActor {
  userId: string;
  apiKeyId: string | null;
}

export interface CorrectionEventView {
  correctionId: string;
  revision: number;
  questionId: string;
  questionText: string;
  questionType: string;
  systemField: string | null;
  isSensitive: boolean;
  before: CorrectionValue | null;
  after: CorrectionValue | null;
  reason: string;
  changeRequestId: string | null;
  userName?: string;
  createdAt: string;
  valuesRedacted?: boolean;
}

export interface CorrectionResult {
  correctionRevision: number;
  correction: CorrectionEventView;
  discrepanciesCreated: number;
}

interface ResponseRow {
  response_id: string;
  text_value: string | null;
  numeric_value: number | null;
  boolean_value: boolean | null;
  option_id: string | null;
  option_text: string | null;
}

const badRequest = (code: string, message: string) =>
  new BadRequestException({ code, message });

/** Valor de la respuesta actual (todas las filas de la pregunta) para el historial. */
export function valueOfRows(rows: ResponseRow[]): CorrectionValue | null {
  if (rows.length === 0) return null;
  const optionRows = rows.filter((r) => r.option_id);
  return {
    optionIds: optionRows.length ? optionRows.map((r) => r.option_id!) : null,
    optionTexts: optionRows.length
      ? optionRows.map((r) => r.option_text ?? '')
      : null,
    textValue: rows.find((r) => r.text_value !== null)?.text_value ?? null,
    numericValue:
      rows.find((r) => r.numeric_value !== null)?.numeric_value ?? null,
    booleanValue:
      rows.find((r) => r.boolean_value !== null)?.boolean_value ?? null,
  };
}

/**
 * Vista pública de un evento. Con API key no se expone el autor (el MCP no
 * muestra personas) y los valores sensibles o de «Otros» salen redactados (D11).
 */
export function toEventView(
  e: {
    event_id: string;
    revision: number;
    question_id: string;
    question_text: string;
    question_type: string;
    system_field: string | null;
    is_sensitive: boolean;
    before: CorrectionValue | null;
    after: CorrectionValue | null;
    reason: string;
    change_request_id: string | null;
    user_name: string;
    created_at: Date;
  },
  viaApiKey: boolean,
): CorrectionEventView {
  const hasOtherText =
    CHOICE_TYPES.has(e.question_type) &&
    (e.before?.textValue != null || e.after?.textValue != null);
  const redact = viaApiKey && (e.is_sensitive || hasOtherText);
  const view: CorrectionEventView = {
    correctionId: e.event_id,
    revision: e.revision,
    questionId: e.question_id,
    questionText: e.question_text,
    questionType: e.question_type,
    systemField: e.system_field,
    isSensitive: e.is_sensitive,
    before: redact ? null : e.before,
    after: redact ? null : e.after,
    reason: e.reason,
    changeRequestId: e.change_request_id,
    createdAt: new Date(e.created_at).toISOString(),
  };
  if (!viaApiKey) view.userName = e.user_name;
  if (redact) view.valuesRedacted = true;
  return view;
}

/** Spec 118 — corrección de una respuesta de una encuesta ya sincronizada. */
@Injectable()
export class ResponseCorrectionsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly extraction: FarmerExtractionService,
  ) {}

  async correct(
    surveyId: string,
    questionId: string,
    dto: CorrectResponseDto,
    actor: CorrectionActor,
  ): Promise<CorrectionResult> {
    return this.dataSource.transaction(async (manager) => {
      // Orden fijo de locks (D4): primero el del batch, luego el de extracción.
      await manager.query("SET LOCAL lock_timeout = '10s'");
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `responses-batch:${surveyId}`,
      ]);
      await this.extraction.lockSurvey(manager, surveyId);

      const [survey] = await manager.query<
        { origin: string; correction_revision: number }[]
      >(
        `SELECT origin, correction_revision FROM surveys WHERE survey_id = $1`,
        [surveyId],
      );
      if (!survey) throw new NotFoundException('Survey not found');

      const question = await manager.getRepository(Question).findOne({
        where: { questionId },
        relations: { type: true },
      });
      if (!question) throw new NotFoundException('Question not found');

      if (survey.origin === 'public') {
        throw badRequest(
          CORRECTION_CODES.NOT_ALLOWED,
          'Las encuestas del canal público no se corrigen.',
        );
      }
      const blocked = notCorrectableReason(question);
      if (blocked) throw badRequest(CORRECTION_CODES.NOT_ALLOWED, blocked);

      const [{ count: inInstrument }] = await manager.query<
        { count: number }[]
      >(
        `SELECT count(*)::int AS count
           FROM surveys_instruments si
           JOIN sections s ON s.instrument_id = si.instrument_id
           JOIN questions q ON q.section_id = s.section_id
          WHERE si.survey_id = $1 AND q.question_id = $2`,
        [surveyId, questionId],
      );
      if (inInstrument === 0) {
        throw badRequest(
          CORRECTION_CODES.QUESTION_NOT_IN_SURVEY,
          'La pregunta no pertenece a un instrumento de la encuesta.',
        );
      }

      const [{ count: total }] = await manager.query<{ count: number }[]>(
        `SELECT count(*)::int AS count FROM responses WHERE survey_id = $1`,
        [surveyId],
      );
      if (total === 0) {
        throw new ConflictException({
          code: CORRECTION_CODES.NOT_SUBMITTED,
          message:
            'La encuesta aún no tiene respuestas: debe llegar primero el envío.',
        });
      }

      if (dto.expectedRevision !== survey.correction_revision) {
        throw new ConflictException({
          code: CORRECTION_CODES.REVISION_CONFLICT,
          message:
            'La encuesta se corrigió mientras se editaba. Recarga y vuelve a intentar.',
          currentRevision: survey.correction_revision,
        });
      }

      const answer = await this.validateAnswer(manager, question, dto);

      if (dto.changeRequestId) {
        const found = await manager.query<unknown[]>(
          `SELECT 1 FROM change_requests WHERE change_request_id = $1`,
          [dto.changeRequestId],
        );
        if (found.length === 0) {
          throw new NotFoundException('Solicitud de cambio no encontrada');
        }
      }

      const rows = await manager.query<ResponseRow[]>(
        `SELECT r.response_id, r.text_value, r.numeric_value, r.boolean_value,
                r.option_id, o.text AS option_text
           FROM responses r
           LEFT JOIN options_question o ON o.option_id = r.option_id
          WHERE r.survey_id = $1 AND r.question_id = $2
          ORDER BY r.created_at, r.response_id`,
        [surveyId, questionId],
      );
      if (rows.length === 0) {
        throw badRequest(
          CORRECTION_CODES.NOT_ALLOWED,
          'La pregunta no tiene respuesta que corregir.',
        );
      }

      // Antes de reemplazar: lo que la encuesta aporta a la ficha (D9).
      const submittedBefore = await this.extraction.snapshotSubmitted(
        manager,
        surveyId,
      );

      const options = await this.optionsOf(manager, answer.optionIds);
      const before = valueOfRows(rows);
      const after: CorrectionValue = {
        optionIds: answer.optionIds.length ? answer.optionIds : null,
        optionTexts: answer.optionIds.length
          ? answer.optionIds.map((id) => options.get(id)!.text)
          : null,
        textValue: answer.textValue,
        numericValue: answer.numericValue,
        booleanValue: answer.booleanValue,
      };

      await this.replaceRows(
        manager,
        surveyId,
        questionId,
        question.type.name,
        rows,
        answer,
        options,
      );

      // D9: la ficha no se pisa; las diferencias quedan como discrepancias.
      const discrepanciesCreated =
        await this.extraction.reevaluateAfterCorrection(
          manager,
          surveyId,
          submittedBefore,
        );

      // `updated_at` no se toca (D8): el detalle lo usa como «sincronizada».
      const [bumped] = await manager.query<
        [{ correction_revision: number }[], number]
      >(
        `UPDATE surveys SET correction_revision = correction_revision + 1
          WHERE survey_id = $1 RETURNING correction_revision`,
        [surveyId],
      );
      const revision = bumped[0].correction_revision;

      const [user] = await manager.query<{ name: string; last_name: string }[]>(
        `SELECT name, last_name FROM users WHERE user_id = $1`,
        [actor.userId],
      );
      const userName = user ? `${user.name} ${user.last_name}`.trim() : 'N/D';

      const [event] = await manager.query<
        { event_id: string; created_at: Date }[]
      >(
        `INSERT INTO response_correction_events
           (survey_id, question_id, revision, "before", "after", reason,
            user_id, user_name, api_key_id, change_request_id)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, $10)
         RETURNING event_id, created_at`,
        [
          surveyId,
          questionId,
          revision,
          before ? JSON.stringify(before) : null,
          JSON.stringify(after),
          dto.reason,
          actor.userId,
          userName,
          actor.apiKeyId,
          dto.changeRequestId ?? null,
        ],
      );

      return {
        correctionRevision: revision,
        correction: toEventView(
          {
            event_id: event.event_id,
            revision,
            question_id: questionId,
            question_text: question.text,
            question_type: question.type.name,
            system_field: question.systemField ?? null,
            is_sensitive: question.isSensitive,
            before,
            after,
            reason: dto.reason,
            change_request_id: dto.changeRequestId ?? null,
            user_name: userName,
            created_at: event.created_at,
          },
          actor.apiKeyId !== null,
        ),
        discrepanciesCreated,
      };
    });
  }

  /** `GET /surveys/:id/corrections` — historial, del más reciente al más antiguo. */
  async list(
    surveyId: string,
    viaApiKey: boolean,
  ): Promise<{
    surveyId: string;
    correctionRevision: number;
    items: CorrectionEventView[];
  }> {
    const [survey] = await this.dataSource.query<
      { correction_revision: number }[]
    >(`SELECT correction_revision FROM surveys WHERE survey_id = $1`, [
      surveyId,
    ]);
    if (!survey) throw new NotFoundException('Survey not found');

    const rows = await this.dataSource.query<
      Parameters<typeof toEventView>[0][]
    >(
      `SELECT e.event_id, e.revision, e.question_id, q.text AS question_text,
              t.name AS question_type, q.system_field, q.is_sensitive,
              e."before", e."after", e.reason, e.change_request_id,
              e.user_name, e.created_at
         FROM response_correction_events e
         JOIN questions q ON q.question_id = e.question_id
         JOIN types_of_questions t ON t.type_id = q.type_id
        WHERE e.survey_id = $1
        ORDER BY e.revision DESC`,
      [surveyId],
    );
    return {
      surveyId,
      correctionRevision: survey.correction_revision,
      items: rows.map((row) => toEventView(row, viaApiKey)),
    };
  }

  /** Campos del tipo + opciones de la pregunta, vigentes y con «Otros» bien usado. */
  private async validateAnswer(
    manager: EntityManager,
    question: Question,
    input: CorrectionInput,
  ): Promise<NormalizedAnswer> {
    const typeName = question.type.name;
    const normalized = normalizeAnswer(typeName, input);
    if (!normalized.ok) {
      throw badRequest(CORRECTION_CODES.INVALID_VALUE, normalized.message);
    }
    const { answer } = normalized;

    const options = await this.optionsOf(manager, answer.optionIds);
    for (const id of answer.optionIds) {
      const option = options.get(id);
      if (!option) {
        throw badRequest(
          CORRECTION_CODES.INVALID_VALUE,
          `La opción ${id} no existe.`,
        );
      }
      const problem = checkOptionBelongs(option, question);
      if (problem) throw badRequest(CORRECTION_CODES.INVALID_VALUE, problem);
      if (option.archivedAt) {
        throw badRequest(
          CORRECTION_CODES.INVALID_VALUE,
          `La opción «${option.text}» está archivada.`,
        );
      }
    }

    if (CHOICE_TYPES.has(typeName) && answer.textValue !== null) {
      if (!answer.optionIds.some((id) => options.get(id)?.isOther)) {
        throw badRequest(
          CORRECTION_CODES.INVALID_VALUE,
          'El texto solo se admite junto a la opción «Otros».',
        );
      }
      if (answer.textValue.length > OTHER_TEXT_MAX_LENGTH) {
        throw badRequest(
          CORRECTION_CODES.INVALID_VALUE,
          `El texto de «Otros» admite hasta ${OTHER_TEXT_MAX_LENGTH} caracteres.`,
        );
      }
    }
    return answer;
  }

  private async optionsOf(
    manager: EntityManager,
    ids: string[],
  ): Promise<Map<string, OptionQuestion>> {
    if (ids.length === 0) return new Map();
    const options = await manager.getRepository(OptionQuestion).find({
      where: { optionId: In(ids) },
      relations: { question: true },
    });
    return new Map(options.map((o) => [o.optionId, o]));
  }

  /**
   * D2: una sola fila se actualiza en sitio (conserva `response_id`); la
   * selección múltiple borra y reinserta las filas de la pregunta.
   */
  private async replaceRows(
    manager: EntityManager,
    surveyId: string,
    questionId: string,
    typeName: string,
    rows: ResponseRow[],
    answer: NormalizedAnswer,
    options: Map<string, OptionQuestion>,
  ): Promise<void> {
    if (typeName !== 'multiple_choice' && rows.length === 1) {
      await manager.query(
        `UPDATE responses
            SET text_value = $2, numeric_value = $3, boolean_value = $4,
                option_id = $5, updated_at = now()
          WHERE response_id = $1`,
        [
          rows[0].response_id,
          answer.textValue,
          answer.numericValue,
          answer.booleanValue,
          answer.optionIds[0] ?? null,
        ],
      );
      return;
    }

    await manager.query(
      `DELETE FROM responses WHERE survey_id = $1 AND question_id = $2`,
      [surveyId, questionId],
    );
    const ids = answer.optionIds.length ? answer.optionIds : [null];
    for (const optionId of ids) {
      await manager.query(
        `INSERT INTO responses
           (response_id, survey_id, question_id, text_value, numeric_value,
            boolean_value, option_id)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)`,
        [
          surveyId,
          questionId,
          // El texto de «Otros» va en la fila de esa opción.
          optionId && options.get(optionId)?.isOther ? answer.textValue : null,
          answer.numericValue,
          answer.booleanValue,
          optionId,
        ],
      );
    }
  }
}
