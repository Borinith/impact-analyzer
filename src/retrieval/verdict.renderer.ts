import { ChangeResult, overallStatus } from './verdict.aggregate.js';
import { Citation, Verdict, VerdictStatus } from './verdict.schema.js';

/**
 * Where the verdict points: repository and commit for permalinks, plus optional scope.
 */
export type RenderContext = {
  repo: string;
  commitSha: string;
  schema?: string;
  affected?: string[];
};

/**
 * The subset of a validation report the renderer reads; the full report satisfies it.
 */
export type RenderInput = {
  verdict: Verdict;
  uncoveredTerms: string[];
  forcedUncertain: string | null;
  hallucinatedCitations: Citation[];
  clientGroundedClaims: number;
  citationPrecision: number | null;
};

/**
 * Renders one citation as a permalink pinned to the indexed commit.
 *
 * The commit SHA is used rather than a branch name so the link keeps pointing at the
 * evidence the verdict was actually derived from after the branch moves on.
 *
 * @param c - Citation carrying a repository-relative path and an absolute line number.
 * @param ctx - Repository and commit used to build the URL.
 * @returns Markdown link labelled `path:line`.
 */
function citationLink(c: Citation, ctx: RenderContext): string {
  const path = c.path.replace(/^\.?\//, '');
  return `[\`${path}:${c.line}\`](https://github.com/${ctx.repo}/blob/${ctx.commitSha}/${path}#L${c.line})`;
}

/**
 * Renders everything below the heading: scope, withheld reason, claims with permalinks,
 * unadjudicated identifiers, unverified dependencies and collapsed diagnostics.
 *
 * Shared by the single-verdict comment and the multi-schema report so both surfaces stay
 * identical; only the heading differs. Every branch begins with a blank line, so callers
 * append these lines directly after their own heading.
 *
 * @param report - Validation report; only the fields declared in RenderInput are read.
 * @param ctx - Permalink target and optional scope; omit schema when the heading names it.
 * @returns Markdown lines without a heading, never empty.
 */
function renderBody(report: RenderInput, ctx: RenderContext): string[] {
  const { verdict } = report;
  const lines: string[] = [];

  const n = ctx.affected?.length ?? 0;
  const scope = [
    ctx.schema,
    n ? `${n} identifier${n === 1 ? '' : 's'} checked` : null
  ].filter(Boolean).join(' · ');

  if (scope) {
    lines.push('', scope);
  }

  if (report.forcedUncertain) {
    lines.push('', `**Verdict withheld:** ${report.forcedUncertain}`);
  }

  if (verdict.claims.length) {
    lines.push('');

    for (const cl of verdict.claims) {
      lines.push(`- ${cl.text}`);

      if (cl.citations.length) {
        lines.push(`  ${cl.citations.map((c) => citationLink(c, ctx)).join(' · ')}`);
      }
    }
  } else {
    lines.push('', '_No claim was grounded in consumer code._');
  }

  if (report.uncoveredTerms.length) {
    lines.push('', `**Not adjudicated:** ${report.uncoveredTerms.join(', ')}`);
  }

  if (verdict.missingEvidence.length) {
    lines.push('', '**Could not verify**', ...verdict.missingEvidence.map((m) => `- ${m}`));
  }

  lines.push(
    '',
    '<details><summary>Diagnostics</summary>',
    '',
    `- claims grounded in consumer code: ${report.clientGroundedClaims}`,
    `- citations rejected as ungrounded: ${report.hallucinatedCitations.length}`,
    `- citation precision: ${report.citationPrecision === null ? 'n/a' : report.citationPrecision.toFixed(3)}`,
    '',
    'Precision is biased low for claims proving absence: such a claim cannot cite a line containing the identifier.',
    '',
    '</details>'
  );

  return lines;
}

/**
 * Renders one validated verdict as a standalone pull-request comment.
 *
 * @param report - Validation report.
 * @param ctx - Repository and commit for permalinks, optionally schema and affected list.
 * @returns Markdown with a level-3 heading; never throws on an empty claim set.
 */
export function renderVerdict(report: RenderInput, ctx: RenderContext): string {
  return [
    `### Contract impact: ${report.verdict.status}`,
    ...renderBody(report, ctx),
  ].join('\n');
}

/**
 * Renders a whole contract check as one pull-request comment.
 *
 * The overall status leads, so a reviewer sees the actionable conclusion first; each
 * schema follows as its own section with its own citations. Skipped schemas are listed
 * rather than omitted: a reader must be able to tell "not affected" from "not looked at".
 *
 * @param results - Adjudicated schemas in deterministic order.
 * @param skipped - Schemas deliberately not sent to the model, with reasons.
 * @param ctx - Repository and commit used for permalinks across all sections.
 * @returns Markdown for the entire check; states explicitly when nothing was adjudicable.
 */
export function renderCheckReport(
  results: ChangeResult[],
  skipped: { schema: string; reason: string }[],
  ctx: RenderContext,
  pending: string[] = []
): string {
  const completed = overallStatus(results.map((r) => r.report.verdict.status));

  /**
   * A pending schema blocks a safe headline but not a breaking one.
   *
   * Safe asserts that nothing breaks, which cannot be claimed about a change not yet examined.
   * A proven break stays actionable: partial coverage must not suppress evidence we already have.
   */
  const overall = pending.length && completed === VerdictStatus.Safe
    ? VerdictStatus.Uncertain
    : completed;

  const lines: string[] = [`### Contract check: ${overall}`];

  if (!results.length) {
    lines.push('', '_No adjudicable contract change._');
  }

  for (const r of results) {
    lines.push('', `#### ${r.schema} — ${r.report.verdict.status}`);
    lines.push(...renderBody(r.report, { ...ctx, schema: undefined, affected: r.affected }));
  }

  if (pending.length) {
    lines.push('', `**Pending adjudication:** ${pending.join(', ')}`);
  }

  if (skipped.length) {
    lines.push('', '**Not assessed**', ...skipped.map((s) => `- ${s.schema} — ${s.reason}`));
  }

  return lines.join('\n');
}
