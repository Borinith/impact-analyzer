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
 * Renders a validated verdict as a pull-request comment.
 *
 * The headline carries only what a reviewer acts on: the status, the claims and their
 * permalinks. Internal quality metrics are collapsed into a diagnostics block, because
 * citation precision is structurally biased low for claims proving absence — such a claim
 * cannot cite a line containing the identifier — and leading with it would discredit
 * correct verdicts.
 *
 * What is NOT known is never hidden: a withheld verdict, unadjudicated identifiers and
 * unverified dependencies are rendered in the open. That surface is the reason the tool
 * can be trusted at all.
 *
 * @param report - Validation report; only the fields declared in RenderInput are read.
 * @param ctx - Repository and commit for permalinks, optionally the schema and affected list.
 * @returns Markdown ready to post as a comment; never throws on an empty claim set.
 */
export function renderVerdict(report: RenderInput, ctx: RenderContext): string {
  const { verdict } = report;
  const label = verdict.status === VerdictStatus.Breaking
    ? 'Breaking'
    : verdict.status === VerdictStatus.Safe
      ? 'Safe'
      : 'Uncertain';

  const lines: string[] = [`### Contract impact: ${label}`];

  const scope = [
    ctx.schema,
    ctx.affected?.length ? `${ctx.affected.length} identifier(s) checked` : null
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

  return lines.join('\n');
}
