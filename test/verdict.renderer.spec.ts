import { ChangeResult } from '../src/retrieval/verdict.aggregate.js';
import { renderCheckReport, RenderInput, renderVerdict } from '../src/retrieval/verdict.renderer.js';
import { Claim, Verdict, VerdictStatus } from '../src/retrieval/verdict.schema.js';

const ctx = {
  repo: 'owner/name',
  commitSha: 'abc123',
  schema: 'Medicine',
  affected: ['comment']
};

const report = (over: Partial<RenderInput> = {}): RenderInput => ({
  verdict: {
    status: VerdictStatus.Breaking,
    claims: [{ text: 'sends Comment', citations: [{ path: 'src/a.ts', line: 231 }] }],
    missingEvidence: [],
  },
  uncoveredTerms: [],
  forcedUncertain: null,
  hallucinatedCitations: [],
  clientGroundedClaims: 1,
  citationPrecision: 1,
  ...over
});

/**
 * Builds a change result whose verdict carries the given status.
 *
 * Reuses the shared report fixture and replaces only the status: Partial<RenderInput> is
 * shallow, so overriding verdict wholesale would drop the grounded claim that the safe path
 * requires, and the test would exercise the grounding guard instead of the headline logic.
 *
 * @param schema - Schema name shown in the section heading.
 * @param status - Verdict status the aggregate should see.
 * @returns A change result with one grounded claim and clean metrics.
 */
const change = (schema: string, status: VerdictStatus): ChangeResult => {
  const base = report();
  return {
    schema,
    affected: ['x'],
    report: {
      ...base,
      verdict: { ...base.verdict, status }
    }
  };
};

describe('renderVerdict', () => {
  const verdict = (status: VerdictStatus, claims: Claim[], missingEvidence: string[]): Verdict =>
    ({ status, claims, missingEvidence }) as Verdict;

  it('Labels each status distinctly', () => {
    expect(renderVerdict(report(), ctx)).toContain('Contract impact: breaking');
    expect(renderVerdict(report({ verdict: verdict(VerdictStatus.Safe, [], []) }), ctx))
      .toContain('Contract impact: safe');
    expect(renderVerdict(report({ verdict: verdict(VerdictStatus.Uncertain, [], []) }), ctx))
      .toContain('Contract impact: uncertain');
  });

  it('Pins permalinks to the indexed commit and line', () => {
    const md = renderVerdict(report(), ctx);
    expect(md).toContain('https://github.com/owner/name/blob/abc123/src/a.ts#L231');
  });

  it('Strips a leading relative prefix from paths', () => {
    const r = report();
    r.verdict.claims[0].citations[0].path = './src/a.ts';
    expect(renderVerdict(r, ctx)).toContain('blob/abc123/src/a.ts#L231');
  });

  it('States why a verdict was withheld', () => {
    const md = renderVerdict(report({ forcedUncertain: 'Context truncated' }), ctx);
    expect(md).toContain('**Verdict withheld:** Context truncated');
  });

  it('Surfaces unadjudicated identifiers', () => {
    expect(renderVerdict(report({ uncoveredTerms: ['shortName'] }), ctx))
      .toContain('**Not adjudicated:** shortName');
  });

  it('Surfaces what could not be verified', () => {
    const r = report();
    r.verdict.missingEvidence = ['create path not shown'];
    expect(renderVerdict(r, ctx)).toContain('**Could not verify**');
    expect(renderVerdict(r, ctx)).toContain('- create path not shown');
  });

  it('Keeps precision out of the headline', () => {
    const headline = renderVerdict(report({ citationPrecision: 0 }), ctx).split('<details>')[0];
    expect(headline.toLowerCase()).not.toContain('precision');
  });

  it('Renders an empty claim set without claiming evidence', () => {
    const md = renderVerdict(report({ verdict: { status: VerdictStatus.Uncertain, claims: [], missingEvidence: [] } }), ctx);
    expect(md).toContain('No claim was grounded in consumer code');
  });

  it('Does not repeat the verdict heading inside a report', () => {
    const md = renderCheckReport([{ schema: 'Medicine', affected: ['comment'], report: report() }], [], ctx);
    expect(md).toContain('#### Medicine — breaking');
    expect(md).not.toContain('Contract impact:');
  });

  it('Never headlines safe while a schema is pending', () => {
    const md = renderCheckReport([change('A', VerdictStatus.Safe)], [], ctx, ['B']);
    expect(md).toContain('### Contract check: uncertain');
    expect(md).toContain('#### A — safe');
    expect(md).toContain('**Pending adjudication:** B');
  });

  it('Keeps a proven break while a schema is pending', () => {
    const md = renderCheckReport([change('A', VerdictStatus.Breaking)], [], ctx, ['B']);
    expect(md).toContain('### Contract check: breaking');
  });

  it('Headlines safe when nothing is pending', () => {
    const md = renderCheckReport([change('A', VerdictStatus.Safe)], [], ctx);
    expect(md).toContain('### Contract check: safe');
  });
});
