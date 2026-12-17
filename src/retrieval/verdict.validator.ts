import { hitLines, matchesTerm, RetrievedChunk } from "./context-builder.js";
import { Citation, Claim, ValidationReport, Verdict, VerdictStatus } from "./verdict.schema.js";

/**
 * Measures whether a citation points at a line that actually contains a queried
 * identifier, as opposed to merely falling inside a retrieved chunk.
 *
 * Range membership is a hard requirement enforced by {@link validateVerdict};
 * target accuracy is reported, not enforced, because a claim may legitimately
 * cite a signature or an enclosing statement to establish context.
 *
 * @param citation - Model-produced citation, already range-validated.
 * @param chunks - Retrieved chunks; those matching the cited path are inspected.
 * @param terms - Sanitized query terms.
 * @returns True when the cited line contains at least one term.
 */
export function onTarget(citation: Citation, chunks: RetrievedChunk[], terms: string[]): boolean {
  return chunks
    .filter((c) => c.path === citation.path)
    .some((c) => hitLines(c, terms).includes(citation.line));
}

/**
 * Reads the source text of a cited line from the retrieved chunks.
 *
 * @param c - Citation whose line text is needed.
 * @param chunks - Retrieved chunks; the one containing the line is used.
 * @returns The line text, or an empty string when no chunk covers the location.
 */
function lineText(c: Citation, chunks: RetrievedChunk[]): string {
  const k = chunks.find((x) => x.path === c.path && c.line >= x.startLine && c.line <= x.endLine);
  return k ? (k.body.split('\n')[c.line - k.startLine] ?? '') : '';
}

/**
 * Finds affected identifiers that no claim adjudicates.
 *
 * Coverage is checked deterministically rather than trusted: with several
 * identifiers in one call the model spends its reasoning budget on the most
 * salient one and leaves the rest as open questions. An identifier counts as
 * covered when a claim mentions it or cites a line containing it.
 *
 * @param claims - Claims that survived citation validation.
 * @param chunks - Retrieved chunks, used to read cited line text.
 * @param terms - Affected identifiers from the contract diff.
 * @returns Terms with no adjudicating claim; empty when coverage is complete.
 */
export function uncoveredTerms(claims: Claim[], chunks: RetrievedChunk[], terms: string[]): string[] {
  return terms.filter((t) => !claims.some((c) =>
    matchesTerm(c.text, t) || c.citations.some((x) => matchesTerm(lineText(x, chunks), t))));
}

/**
 * Validates a model-produced verdict against the evidence actually retrieved.
 *
 * Enforces four invariants, all checkable without trusting the model:
 * every citation must fall inside a retrieved chunk; a claim without surviving
 * citations is rejected; a truncated context forbids `safe` and `safe` requires
 * at least one claim grounded in client code outside the graph.
 *
 * @param raw - Parsed model output.
 * @param ctx - Retrieved chunks, dropped chunks, and files known to the graph.
 * @returns Corrected verdict plus counters for hallucinations and rejections.
 */
export function validateVerdict(
  raw: Verdict,
  ctx: { chunks: RetrievedChunk[]; dropped: { path: string }[]; graphFiles: Set<string>, terms: string[] }
): ValidationReport {
  const hallucinatedCitations: Citation[] = [];
  const rejected: { claim: Claim; reason: string }[] = [];
  const claims: Claim[] = [];

  const inContext = (c: Citation) =>
    ctx.chunks.some((k) => k.path === c.path && c.line >= k.startLine && c.line <= k.endLine);

  for (const claim of raw.claims ?? []) {
    const good = (claim.citations ?? []).filter(inContext);
    hallucinatedCitations.push(...(claim.citations ?? []).filter((c) => !inContext(c)));

    if (!good.length) {
      rejected.push({ claim, reason: 'No citation inside retrieved context' });
      continue;
    }

    claims.push({ text: claim.text, citations: good });
  }

  const clientGroundedClaims = claims.filter((c) =>
    c.citations.some((x) => !ctx.graphFiles.has(x.path))).length;

  let forcedUncertain: string | null = null;
  const uncovered = uncoveredTerms(claims, ctx.chunks, ctx.terms);

  if (ctx.dropped.length) {
    forcedUncertain = 'Context truncated: evidence did not fit the budget';
  }
  else if (!claims.length) {
    forcedUncertain = 'No grounded claims survived validation';
  }
  else if (raw.status === VerdictStatus.Safe && clientGroundedClaims === 0) {
    forcedUncertain = 'Safe verdict requires client-grounded evidence';
  }
  else if (raw.status === VerdictStatus.Safe && uncovered.length) {
    forcedUncertain = `Safe verdict with unadjudicated identifiers: ${uncovered.join(', ')}`;
  }

  const notes = [...(raw.missingEvidence ?? [])];

  if (uncovered.length) {
    notes.push(`Not adjudicated: ${uncovered.join(', ')}`);
  }

  if (forcedUncertain !== null) {
    notes.push(forcedUncertain);
  }

  const kept = claims.flatMap((c) => c.citations);
  const offTargetCitations = kept.filter((c) => !onTarget(c, ctx.chunks, ctx.terms));
  const citationPrecision = kept.length
    ? (kept.length - offTargetCitations.length) / kept.length
    : null;

  return {
    verdict: {
      status: forcedUncertain !== null ? VerdictStatus.Uncertain : raw.status,
      claims,
      missingEvidence: notes
    },
    rejected,
    hallucinatedCitations,
    offTargetCitations,
    citationPrecision,
    clientGroundedClaims,
    forcedUncertain,
    uncoveredTerms: uncovered
  } as ValidationReport;
}
