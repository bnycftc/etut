import { entryComplete } from '../count-entry';

describe('entryComplete', () => {
  it.each([
    ['', '2', 40, false],
    ['2', '28', 40, true],
    ['', '5', 40, true],
    ['', '4', 40, false],
    ['', '0', 40, true],
    ['', '1', 5, true],
    ['', '3', 5, true],
    // Deleting never moves on.
    ['28', '2', 40, false],
    ['2', '', 40, false],
    // The old value is selected on focus: typing over it counts, unless it looks like a delete.
    ['28', '7', 40, true],
    ['28', '0', 40, true],
    ['7', '3', 40, false],
    ['', '-', 40, false],
    ['1', '1a', 40, false],
  ])('%j then %j of %i questions: %s', (previous, next, questions, expected) => {
    expect(entryComplete(previous, next, questions)).toBe(expected);
  });
});
