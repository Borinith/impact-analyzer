import { hitLines, matchesTerm, RetrievedChunk } from "../src/retrieval/context-builder.js";

describe('matchesTerm', () => {
  it('Matches a whole token case-insensitively', () => {
    expect(matchesTerm("columnName: 'Comment'", 'comment')).toBe(true);
  });

  it('Matches after a dot', () => {
    expect(matchesTerm('values.medicineType', 'MedicineType')).toBe(true);
  });

  it('Matches before interpolation braces', () => {
    expect(matchesTerm('name="comment{{medicine.id}}"', 'comment')).toBe(true);
  });

  it('Does not match a plural form', () => {
    expect(matchesTerm("joinTableName = 'MedicineTypes';", 'MedicineType')).toBe(false);
  });
});

describe('hitLines', () => {
  const chunk = (startLine: number, body: string): RetrievedChunk => ({
    path: 'x.ts',
    symbol: 'm',
    startLine,
    endLine: startLine + body.split('\n').length - 1,
    body,
    rank: 1
  });

  it('Returns absolute file line numbers', () => {
    const c = chunk(229, ['if (this.hasValue(values.comment)) {', "  columnName: 'Comment',", '}'].join('\n'));
    expect(hitLines(c, ['comment'])).toEqual([229, 230]);
  });

  it('Does not treat a plural form as a hit for the singular term', () => {
    expect(hitLines(chunk(1, "joinTableName = 'MedicineTypes';"), ['MedicineType'])).toEqual([]);
  });
});
