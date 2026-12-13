import { ROLES } from '../auth/constants';
import {
  WRITE_CODES,
  attachmentProblem,
  canWriteSurvey,
  decideSingleCreate,
  membershipMode,
} from './response-write-rules';

describe('Spec 119 — reglas de escritura de respuestas', () => {
  describe('canWriteSurvey (D1)', () => {
    const pollster = { userId: 'u1', role: ROLES.POLLSTER };

    it('un POLLSTER escribe en su encuesta y en una sin dueño', () => {
      expect(canWriteSurvey(pollster, 'u1')).toBe(true);
      expect(canWriteSurvey(pollster, null)).toBe(true);
      expect(canWriteSurvey(pollster, undefined)).toBe(true);
    });

    it('un POLLSTER no escribe en la encuesta de otro', () => {
      expect(canWriteSurvey(pollster, 'u2')).toBe(false);
    });

    it('un rol desconocido o nulo sigue la regla del dueño (niega por defecto)', () => {
      expect(canWriteSurvey({ userId: 'u1', role: null }, 'u2')).toBe(false);
      expect(canWriteSurvey({ userId: 'u1', role: 'otro' }, 'u2')).toBe(false);
      expect(canWriteSurvey({ userId: 'u1', role: null }, 'u1')).toBe(true);
    });

    it('ADMIN y RESEARCHER escriben en cualquiera', () => {
      expect(canWriteSurvey({ userId: 'a', role: ROLES.ADMIN }, 'u2')).toBe(
        true,
      );
      expect(
        canWriteSurvey({ userId: 'r', role: ROLES.RESEARCHER }, 'u2'),
      ).toBe(true);
    });
  });

  describe('membershipMode (D4)', () => {
    it('solo "enforce" rechaza; cualquier otro valor observa', () => {
      expect(membershipMode('enforce')).toBe('enforce');
      expect(membershipMode(' ENFORCE ')).toBe('enforce');
      expect(membershipMode(undefined)).toBe('observe');
      expect(membershipMode('observe')).toBe('observe');
      expect(membershipMode('otra cosa')).toBe('observe');
    });
  });

  describe('decideSingleCreate (D2)', () => {
    it('crea si la pregunta no tiene respuesta', () => {
      expect(decideSingleCreate([], 'att')).toEqual({ kind: 'create' });
    });

    it('devuelve la fila existente si ya tiene ese mismo adjunto', () => {
      expect(
        decideSingleCreate(
          [{ responseId: 'r1', attachmentIds: ['att'] }],
          'att',
        ),
      ).toEqual({ kind: 'replay', responseId: 'r1' });
    });

    it('es conflicto con otra respuesta previa, con o sin adjunto', () => {
      expect(
        decideSingleCreate([{ responseId: 'r1', attachmentIds: [] }], 'att'),
      ).toEqual({ kind: 'conflict' });
      expect(
        decideSingleCreate(
          [{ responseId: 'r1', attachmentIds: [] }],
          undefined,
        ),
      ).toEqual({ kind: 'conflict' });
    });
  });

  describe('attachmentProblem (D3)', () => {
    const target = { surveyId: 's1', questionId: 'q1' };

    it('acepta un adjunto libre de la misma encuesta y pregunta', () => {
      expect(
        attachmentProblem(
          { surveyId: 's1', questionId: 'q1', linkedResponseId: null },
          target,
        ),
      ).toBeNull();
    });

    it('rechaza otra encuesta u otra pregunta', () => {
      expect(
        attachmentProblem(
          { surveyId: 's2', questionId: 'q1', linkedResponseId: null },
          target,
        ),
      ).toBe(WRITE_CODES.ATTACHMENT_MISMATCH);
      expect(
        attachmentProblem(
          { surveyId: 's1', questionId: 'q2', linkedResponseId: null },
          target,
        ),
      ).toBe(WRITE_CODES.ATTACHMENT_MISMATCH);
    });

    it('rechaza un adjunto ya ligado a otra respuesta', () => {
      expect(
        attachmentProblem(
          { surveyId: 's1', questionId: 'q1', linkedResponseId: 'r9' },
          target,
        ),
      ).toBe(WRITE_CODES.ATTACHMENT_ALREADY_LINKED);
    });
  });
});
