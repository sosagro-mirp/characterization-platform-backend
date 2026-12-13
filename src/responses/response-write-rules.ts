import { BadRequestException, ConflictException } from '@nestjs/common';
import { ROLES } from '../auth/constants';

/**
 * Spec 119 — reglas puras de quién escribe respuestas y con qué adjuntos. Sin
 * acceso a base de datos: se prueban en `response-write-rules.spec.ts`.
 */

/** Códigos de error del contrato del spec 119 (D6). */
export const WRITE_CODES = {
  RESPONSE_ALREADY_EXISTS: 'RESPONSE_ALREADY_EXISTS',
  QUESTION_NOT_IN_SURVEY: 'QUESTION_NOT_IN_SURVEY',
  ATTACHMENT_MISMATCH: 'ATTACHMENT_MISMATCH',
  ATTACHMENT_ALREADY_LINKED: 'ATTACHMENT_ALREADY_LINKED',
  PUBLIC_SURVEY_NOT_WRITABLE: 'PUBLIC_SURVEY_NOT_WRITABLE',
} as const;

export const writeBadRequest = (code: string, message: string) =>
  new BadRequestException({ code, message });

export const responseAlreadyExists = () =>
  new ConflictException({
    code: WRITE_CODES.RESPONSE_ALREADY_EXISTS,
    message:
      'La pregunta ya tiene respuesta en esta encuesta; para cambiarla usa la corrección de respuestas.',
  });

export interface Writer {
  userId: string;
  role: string | null;
}

/**
 * D1 — ADMIN y RESEARCHER escriben en todas; cualquier otro rol (POLLSTER, o
 * uno desconocido: se niega por defecto) solo en sus encuestas o en las que no
 * tienen dueño. Quien llama responde 404 cuando es `false`, sin revelar que la
 * encuesta existe.
 *
 * Se aparta a propósito de la LECTURA del spec 92 (`findSurveyResponses`), que
 * niega al POLLSTER las encuestas sin dueño: para escribir se siguen aceptando,
 * porque el móvil trata como propias las anteriores al spec 86 y aún puede
 * estar enviándolas.
 */
export function canWriteSurvey(
  writer: Writer,
  ownerUserId: string | null | undefined,
): boolean {
  if (writer.role === ROLES.ADMIN || writer.role === ROLES.RESEARCHER) {
    return true;
  }
  return !ownerUserId || ownerUserId === writer.userId;
}

export type MembershipMode = 'observe' | 'enforce';

/**
 * D4 — se lee en cada petición, no al arrancar: así se cambia en Railway sin
 * redesplegar el código y las pruebas recorren los dos modos.
 */
export function membershipMode(
  raw: string | undefined = process.env.RESPONSES_QUESTION_MEMBERSHIP,
): MembershipMode {
  return raw?.trim().toLowerCase() === 'enforce' ? 'enforce' : 'observe';
}

export interface ExistingAnswer {
  responseId: string;
  attachmentIds: string[];
}

export type SingleCreateDecision =
  | { kind: 'create' }
  | { kind: 'replay'; responseId: string }
  | { kind: 'conflict' };

/**
 * D2 — el individual solo da de alta. Si la pregunta ya tiene una fila con el
 * mismo adjunto ligado es un reenvío (devuelve esa fila); cualquier otra
 * respuesta previa es un conflicto.
 */
export function decideSingleCreate(
  existing: ExistingAnswer[],
  attachmentId: string | undefined,
): SingleCreateDecision {
  if (existing.length === 0) return { kind: 'create' };
  if (attachmentId) {
    const same = existing.find((r) => r.attachmentIds.includes(attachmentId));
    if (same) return { kind: 'replay', responseId: same.responseId };
  }
  return { kind: 'conflict' };
}

export interface AttachmentFacts {
  surveyId: string;
  questionId: string;
  linkedResponseId: string | null;
}

/** D3 — el adjunto es de esta encuesta y pregunta, y no está ligado a otra respuesta. */
export function attachmentProblem(
  attachment: AttachmentFacts,
  target: { surveyId: string; questionId: string },
): string | null {
  if (
    attachment.surveyId !== target.surveyId ||
    attachment.questionId !== target.questionId
  ) {
    return WRITE_CODES.ATTACHMENT_MISMATCH;
  }
  if (attachment.linkedResponseId) return WRITE_CODES.ATTACHMENT_ALREADY_LINKED;
  return null;
}
