import { parseVerdict } from '../src/retrieval/verdict.parser.js';
import { VerdictStatus } from '../src/retrieval/verdict.schema.js';

/**
 * The parser is the trust boundary between model output and the validator.
 * These cases pin two guarantees: unusable payloads degrade to null rather than
 * throwing, and malformed citations survive parsing so the validator can count
 * them as hallucinations instead of them silently disappearing.
 */
describe('parseVerdict', () => {
  it('parses a clean JSON verdict', () => {
    const v = parseVerdict('{"status":"breaking","claims":[{"text":"t","citations":[{"path":"a.ts","line":231}]}]}')!;
    expect(v.status).toBe(VerdictStatus.Breaking);
    expect(v.claims).toHaveLength(1);
    expect(v.claims[0].citations).toEqual([{ path: 'a.ts', line: 231 }]);
  });

  it('parses JSON inside a code fence', () => {
    const v = parseVerdict('```json\n{"status":"safe","claims":[]}\n```')!;
    expect(v.status).toBe(VerdictStatus.Safe);
    expect(v.claims).toEqual([]);
  });

  it('parses JSON surrounded by prose', () => {
    const v = parseVerdict('Here is my assessment:\n{"status":"uncertain","claims":[],"missingEvidence":["need templates"]}\nHope this helps.')!;
    expect(v.status).toBe(VerdictStatus.Uncertain);
    expect(v.missingEvidence).toEqual(['need templates']);
  });

  it('returns null for an unknown status', () => {
    expect(parseVerdict('{"status":"probably-fine","claims":[]}')).toBeNull();
  });

  it('returns null when no object is present', () => {
    expect(parseVerdict('I cannot determine the answer.')).toBeNull();
  });

  it('returns null for malformed JSON', () => {
    expect(parseVerdict('{"status":"breaking", claims:}')).toBeNull();
  });

  it('returns null when claims is not an array', () => {
    expect(parseVerdict('{"status":"breaking","claims":"none"}')).toBeNull();
  });

  // Key test: the broken quote is SAVED as NaN. If you delete it here, the validator
  // will not be able to calculate the hallucination, and the metric will be underestimated.
  it('keeps a non-numeric line as NaN instead of dropping the citation', () => {
    const v = parseVerdict('{"status":"breaking","claims":[{"text":"t","citations":[{"path":"a.ts","line":"abc"}]}]}')!;
    expect(v.claims[0].citations).toHaveLength(1);
    expect(Number.isNaN(v.claims[0].citations[0].line)).toBe(true);
  });

  it('coerces a quoted numeric line to a number', () => {
    const v = parseVerdict('{"status":"breaking","claims":[{"text":"t","citations":[{"path":"a.ts","line":"231"}]}]}')!;
    expect(v.claims[0].citations[0].line).toBe(231);
  });

  it('keeps a citation with a missing path as an empty string', () => {
    const v = parseVerdict('{"status":"breaking","claims":[{"text":"t","citations":[{"line":10}]}]}')!;
    expect(v.claims[0].citations[0].path).toBe('');
  });

  it('normalizes a missing citations array to an empty array', () => {
    const v = parseVerdict('{"status":"breaking","claims":[{"text":"t"}]}')!;
    expect(v.claims[0].citations).toEqual([]);
  });

  it('filters non-string entries out of missingEvidence', () => {
    const v = parseVerdict('{"status":"uncertain","claims":[],"missingEvidence":["ok",42,null]}')!;
    expect(v.missingEvidence).toEqual(['ok']);
  });
});
