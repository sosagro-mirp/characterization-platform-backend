import {
  NUMERIC_WITH_UNIT_MESSAGE,
  OPTION_NOT_OF_QUESTION_MESSAGE,
  checkNumericWithUnit,
  checkOptionBelongs,
} from './answer-validation';
import type { OptionQuestion } from 'src/options-question/entities/option-question.entity';
import type { Question } from 'src/questions/entities/question.entity';

const question = (type: string, questionId = 'q1') =>
  ({ questionId, type: { name: type } }) as unknown as Question;

describe('answer-validation (spec 118, extraído del batch)', () => {
  describe('checkNumericWithUnit', () => {
    const unit = question('numeric_with_unit');

    it('acepta número y unidad', () => {
      expect(checkNumericWithUnit(unit, 3, 'opt')).toBeNull();
      expect(checkNumericWithUnit(unit, 0, 'opt')).toBeNull();
    });

    it.each([
      [undefined, 'opt'],
      [null, 'opt'],
      [3, undefined],
      [3, ''],
    ])('rechaza numericValue=%s optionId=%s', (num, opt) => {
      expect(checkNumericWithUnit(unit, num, opt)).toBe(
        NUMERIC_WITH_UNIT_MESSAGE,
      );
    });

    it('no aplica a otros tipos', () => {
      expect(
        checkNumericWithUnit(question('numeric'), undefined, undefined),
      ).toBeNull();
    });
  });

  describe('checkOptionBelongs', () => {
    const option = (questionId: string) =>
      ({ question: { questionId } }) as unknown as OptionQuestion;

    it('acepta una opción de la pregunta', () => {
      expect(checkOptionBelongs(option('q1'), question('x', 'q1'))).toBeNull();
    });

    it('rechaza una opción de otra pregunta', () => {
      expect(checkOptionBelongs(option('q2'), question('x', 'q1'))).toBe(
        OPTION_NOT_OF_QUESTION_MESSAGE,
      );
    });
  });
});
