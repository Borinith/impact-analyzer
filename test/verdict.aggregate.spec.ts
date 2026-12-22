import { overallStatus } from '../src/retrieval/verdict.aggregate.js';
import { VerdictStatus } from '../src/retrieval/verdict.schema.js';

describe('overallStatus', () => {
  it('Lets a known break dominate safe verdicts', () => {
    expect(overallStatus([VerdictStatus.Safe, VerdictStatus.Breaking, VerdictStatus.Safe])).toBe(VerdictStatus.Breaking);
  });

  it('Lets a break dominate an unknown', () => {
    expect(overallStatus([VerdictStatus.Uncertain, VerdictStatus.Breaking])).toBe(VerdictStatus.Breaking);
  });

  it('Never reports an unknown as safe', () => {
    expect(overallStatus([VerdictStatus.Safe, VerdictStatus.Uncertain])).toBe(VerdictStatus.Uncertain);
  });

  it('Is safe only when every schema is safe', () => {
    expect(overallStatus([VerdictStatus.Safe, VerdictStatus.Safe])).toBe(VerdictStatus.Safe);
  });

  it('Is safe when nothing was adjudicable', () => {
    expect(overallStatus([])).toBe(VerdictStatus.Safe);
  });
});
