import { hitLines, RetrievedChunk, stripRoot } from '../src/retrieval/context-builder.js';
import { Citation, Claim, Verdict, VerdictStatus } from '../src/retrieval/verdict.schema.js';
import { resolveCitationPath, uncoveredTerms, validateVerdict } from '../src/retrieval/verdict.validator.js';

describe('validateVerdict', () => {
  const chunk: RetrievedChunk = { path: 'a.ts', symbol: 'm', startLine: 10, endLine: 20, body: '', rank: 1 };
  const baseCtx = { chunks: [chunk], dropped: [] as { path: string }[], graphFiles: new Set(['Server.cs']), terms: ['comment'] };
  const verdict = (status: VerdictStatus, claims: Claim[], missingEvidence: string[]): Verdict =>
    ({ status, claims, missingEvidence }) as Verdict;
  const claim = (line: number, path = 'a.ts'): Claim => ({ text: 't', citations: [{ path, line }] });
  const missingEvidence: string[] = [];

  it('Keeps a claim citing a retrieved line', () => {
    const r = validateVerdict(verdict(VerdictStatus.Breaking, [claim(15)], missingEvidence), baseCtx);
    expect(r.verdict.status).toBe(VerdictStatus.Breaking);
    expect(r.verdict.claims).toHaveLength(1);
    expect(r.rejected).toHaveLength(0);
    expect(r.hallucinatedCitations).toHaveLength(0);
    expect(r.clientGroundedClaims).toBe(1);
    expect(r.forcedUncertain).toBeNull();
  });

  it('Rejects a citation outside every chunk', () => {
    const r = validateVerdict(verdict(VerdictStatus.Breaking, [claim(99)], missingEvidence), baseCtx);
    expect(r.verdict.claims).toHaveLength(0);
    expect(r.rejected).toHaveLength(1);
    expect(r.hallucinatedCitations).toEqual([{ path: 'a.ts', line: 99 }]);
    expect(r.verdict.status).toBe(VerdictStatus.Uncertain);
    expect(r.forcedUncertain).toMatch(/No grounded claims/);
  });

  it('Rejects a real file with a wrong line', () => {
    const r = validateVerdict(verdict(VerdictStatus.Breaking, [claim(5)], missingEvidence), baseCtx);
    expect(r.rejected).toHaveLength(1);
    expect(r.hallucinatedCitations).toEqual([{ path: 'a.ts', line: 5 }]);
  });

  it('Forces uncertain when context was truncated', () => {
    const ctx = { ...baseCtx, dropped: [{ path: 'b.ts' }] };
    const r = validateVerdict(verdict(VerdictStatus.Safe, [claim(15)], missingEvidence), ctx);
    expect(r.verdict.status).toBe(VerdictStatus.Uncertain);
    expect(r.forcedUncertain).toMatch(/truncated/);
    expect(r.verdict.claims).toHaveLength(1); // цитата валидна, но статус принудительно uncertain
  });

  it('Forces uncertain for safe without client evidence', () => {
    const serverChunk: RetrievedChunk = { path: 'Server.cs', symbol: 'S', startLine: 1, endLine: 50, body: '', rank: 1 };
    const ctx = { chunks: [serverChunk], dropped: [] as { path: string }[], graphFiles: new Set(['Server.cs']), terms: ['comment'] };
    const r = validateVerdict(verdict(VerdictStatus.Safe, [claim(20, 'Server.cs')], missingEvidence), ctx);
    expect(r.verdict.status).toBe(VerdictStatus.Uncertain);
    expect(r.clientGroundedClaims).toBe(0);
    expect(r.forcedUncertain).toMatch(/client-grounded/);
  });

  it('Forces uncertain when all claims are rejected', () => {
    const r = validateVerdict(verdict(VerdictStatus.Breaking, [claim(99), claim(5)], missingEvidence), baseCtx);
    expect(r.verdict.status).toBe(VerdictStatus.Uncertain);
    expect(r.verdict.claims).toHaveLength(0);
    expect(r.rejected).toHaveLength(2);
  });

  it('Keeps good citations and records bad ones within a claim', () => {
    const c: Claim = { text: 't', citations: [{ path: 'a.ts', line: 15 }, { path: 'a.ts', line: 99 }] };
    const r = validateVerdict(verdict(VerdictStatus.Breaking, [c], missingEvidence), baseCtx);
    expect(r.verdict.claims[0].citations).toEqual([{ path: 'a.ts', line: 15 }]);
    expect(r.hallucinatedCitations).toEqual([{ path: 'a.ts', line: 99 }]);
    expect(r.rejected).toHaveLength(0);
  });
});

describe('uncoveredTerms', () => {
  const filters: RetrievedChunk = {
    path: 'filters.ts', symbol: 'buildFilters', startLine: 10, endLine: 13, rank: 1,
    body: [
      'private buildFilters(values: any) {',        // 10
      '  if (this.hasValue(values.comment)) {',     // 11
      "    out.push({ columnName: 'Comment' });",   // 12
      '}',                                          // 13
    ].join('\n'),
  };

  const model: RetrievedChunk = {
    path: 'model.ts', symbol: 'Medicine', startLine: 1, endLine: 3, rank: 1,
    body: ['interface Medicine {', '  count: number;', '}'].join('\n'),
  };

  const chunks = [filters, model];
  const claim = (text: string, citations: Citation[]): Claim => ({ text, citations });

  it('Covers a term present on a cited line, case-insensitively', () => {
    const claims = [claim('filter clause', [{ path: 'filters.ts', line: 12 }])];
    expect(uncoveredTerms(claims, chunks, ['comment'])).toEqual([]);
  });

  it('Covers a term mentioned only in claim text (absence claim)', () => {
    const claims = [claim('shortName is not adopted', [{ path: 'model.ts', line: 1 }])];
    expect(uncoveredTerms(claims, chunks, ['shortName'])).toEqual([]);
  });

  it('Does not credit a term sitting on an uncited line of the same chunk', () => {
    const claims = [claim('signature', [{ path: 'filters.ts', line: 10 }])];
    expect(uncoveredTerms(claims, chunks, ['comment'])).toEqual(['comment']);
  });

  it('Does not credit a citation outside every chunk', () => {
    const claims = [claim('x', [{ path: 'filters.ts', line: 99 }])];
    expect(uncoveredTerms(claims, chunks, ['comment'])).toEqual(['comment']);
  });

  it('Reports only the terms nobody adjudicates', () => {
    const claims = [claim('filter clause', [{ path: 'filters.ts', line: 12 }])];
    expect(uncoveredTerms(claims, chunks, ['comment', 'shortName'])).toEqual(['shortName']);
  });

  it('Reports every term when there are no claims', () => {
    expect(uncoveredTerms([], chunks, ['comment', 'count'])).toEqual(['comment', 'count']);
  });
});

describe('validateVerdict coverage asymmetry', () => {
  const filters: RetrievedChunk = {
    path: 'filters.ts', symbol: 'buildFilters', startLine: 10, endLine: 13, rank: 1,
    body: ['private buildFilters(values: any) {', '  if (this.hasValue(values.comment)) {',
      "    out.push({ columnName: 'Comment' });", '}'].join('\n'),
  };

  const ctx = {
    chunks: [filters], dropped: [] as { path: string }[],
    graphFiles: new Set(['Server.cs']), terms: ['comment', 'shortName'],
  };

  const verdict = (status: VerdictStatus, claims: Claim[], missingEvidence: string[]): Verdict =>
    ({ status, claims, missingEvidence }) as Verdict;
  const claims = [{ text: 'Comment clause rejected', citations: [{ path: 'filters.ts', line: 12 }] }];
  const missingEvidence: string[] = [];

  it('Keeps breaking and records the uncovered term', () => {
    const r = validateVerdict(verdict(VerdictStatus.Breaking, claims, missingEvidence), ctx);
    expect(r.verdict.status).toBe(VerdictStatus.Breaking);
    expect(r.uncoveredTerms).toEqual(['shortName']);
    expect(r.verdict.missingEvidence).toContain('Not adjudicated: shortName');
    expect(r.forcedUncertain).toBeNull();
  });

  it('Always returns missingEvidence as an array', () => {
    const r = validateVerdict(verdict(VerdictStatus.Breaking, claims, missingEvidence), { ...ctx, terms: ['comment'] });
    expect(Array.isArray(r.verdict.missingEvidence)).toBe(true);
    expect(r.verdict.missingEvidence).toEqual([]);
  });

  it('Forces uncertain for safe with an uncovered term', () => {
    const r = validateVerdict(verdict(VerdictStatus.Safe, claims, missingEvidence), ctx);
    expect(r.verdict.status).toBe(VerdictStatus.Uncertain);
    expect(r.forcedUncertain).toMatch(/unadjudicated/);
  });

  it('Keeps safe when every term is adjudicated', () => {
    const full = [...claims, { text: 'shortName not adopted', citations: [{ path: 'filters.ts', line: 10 }] }];
    const r = validateVerdict(verdict(VerdictStatus.Safe, full, missingEvidence), ctx);
    expect(r.verdict.status).toBe(VerdictStatus.Safe);
    expect(r.uncoveredTerms).toEqual([]);
  });
});

describe('hitLines', () => {
  const chunk = (startLine: number, body: string): RetrievedChunk => ({
    path: 'x.ts', symbol: 'm', startLine,
    endLine: startLine + body.split('\n').length - 1, body, rank: 1,
  });

  it('Returns absolute file line numbers', () => {
    const c = chunk(229, ['if (this.hasValue(values.comment)) {', "  columnName: 'Comment',", '}'].join('\n'));
    expect(hitLines(c, ['comment'])).toEqual([229, 230]);
  });

  it('Does not treat a plural form as a hit for the singular term', () => {
    expect(hitLines(chunk(1, "joinTableName = 'MedicineTypes';"), ['MedicineType'])).toEqual([]);
  });
});

describe('validatePath', () => {
  const chunk = (path: string, startLine: number, endLine: number): RetrievedChunk => ({
    path, symbol: 'X', startLine, endLine, rank: 1,
    body: Array.from({ length: endLine - startLine + 1 }, (_, i) => `line ${startLine + i}`).join('\n')
  });

  /**
   * Builds a minimal verdict carrying one claim with one citation.
   *
   * Lets a test vary only the citation location, so a failure points at path handling rather
   * than at fixture shape. The claim text names the queried term, keeping coverage complete so
   * the coverage guard cannot interfere with what the test is measuring.
   *
   * @param path - Path the model cited, possibly mistranscribed.
   * @param line - Line number the model cited.
   * @returns A verdict with one claim, one citation and no missing evidence.
   */
  const verdictWithCitation = (path: string, line: number): Verdict => ({
    status: VerdictStatus.Safe,
    claims: [{ text: 'the consumer never reads x', citations: [{ path, line }] }],
    missingEvidence: []
  });

  const cite = (path: string, line: number): Citation => ({ path, line });

  it('Leaves an exact path untouched', () => {
    const r = resolveCitationPath(cite('a/b.ts', 2), [chunk('a/b.ts', 1, 4)]);
    expect(r.resolution).toBeNull();
    expect(r.citation.path).toBe('a/b.ts');
  });

  it('Does not repair a wrong line in a real file', () => {
    const r = resolveCitationPath(cite('a/b.ts', 99), [chunk('a/b.ts', 1, 4), chunk('a/c/b.ts', 90, 100)]);
    expect(r.resolution).toBeNull();
  });

  it('Repairs an inserted directory segment', () => {
    const r = resolveCitationPath(
      cite('a/wrong/b.ts', 1), [chunk('a/b.ts', 1, 4), chunk('a/other.ts', 1, 9)]);
    expect(r.citation.path).toBe('a/b.ts');
    expect(r.resolution).toEqual({ from: 'a/wrong/b.ts', to: 'a/b.ts', line: 1 });
  });

  it('Refuses an ambiguous file name', () => {
    const r = resolveCitationPath(cite('a/wrong/b.ts', 1), [chunk('a/b.ts', 1, 4), chunk('a/c/b.ts', 1, 4)]);
    expect(r.resolution).toBeNull();
  });

  it('Refuses a line outside the resolved chunk', () => {
    const r = resolveCitationPath(cite('a/wrong/b.ts', 50), [chunk('a/b.ts', 1, 4)]);
    expect(r.resolution).toBeNull();
  });

  it('Counts several chunks of one file as a single candidate', () => {
    const r = resolveCitationPath(
      cite('a/wrong/b.ts', 7), [chunk('a/b.ts', 1, 4), chunk('a/b.ts', 6, 9)]);
    expect(r.citation.path).toBe('a/b.ts');
  });

  it('Keeps a claim alive on a repaired path', () => {
    const r = validateVerdict(verdictWithCitation('a/wrong/b.ts', 1), {
      chunks: [chunk('a/b.ts', 1, 4)], dropped: [], graphFiles: new Set(), terms: ['x']
    });

    expect(r.rejected).toHaveLength(0);
    expect(r.hallucinatedCitations).toHaveLength(0);
    expect(r.resolvedCitations).toHaveLength(1);
    expect(r.verdict.claims[0].citations[0].path).toBe('a/b.ts');
    expect(r.verdict.status).toBe(VerdictStatus.Safe);
  });

  it('Strips the consumer root for display', () => {
    expect(stripRoot('repo/src/app/tabs/a.ts', 'repo/src/app')).toBe('tabs/a.ts');
  });

  it('Leaves paths outside the root intact', () => {
    expect(stripRoot('other/src/a.ts', 'repo/src/app')).toBe('other/src/a.ts');
  });

  it('Expands a shortened citation without recording a repair', () => {
    const r = resolveCitationPath(cite('tabs/a.ts', 2), [chunk('repo/src/app/tabs/a.ts', 1, 4)], 'repo/src/app');
    expect(r.citation.path).toBe('repo/src/app/tabs/a.ts');
    expect(r.resolution).toBeNull();
  });

  it('Still records a repair when the model deviates from the shortened path', () => {
    const r = resolveCitationPath(cite('tabs/wrong/a.ts', 2), [chunk('repo/src/app/tabs/a.ts', 1, 4)], 'repo/src/app');
    expect(r.resolution).not.toBeNull();
  });
});
