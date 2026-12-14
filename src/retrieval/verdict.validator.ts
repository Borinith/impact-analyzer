import { RetrievedChunk } from "./context-builder.js";
import { Citation, Claim, ValidationReport, Verdict, VerdictStatus } from "./verdict.schema.js";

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
  ctx: { chunks: RetrievedChunk[]; dropped: { path: string }[]; graphFiles: Set<string> }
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

  if (ctx.dropped.length) {
    forcedUncertain = 'Context truncated: evidence did not fit the budget';
  }
  else if (!claims.length) {
    forcedUncertain = 'No grounded claims survived validation';
  }
  else if (raw.status === VerdictStatus.Safe && clientGroundedClaims === 0) {
    forcedUncertain = 'Safe verdict requires client-grounded evidence';
  }

  return {
    verdict: {
      status: forcedUncertain !== null ? VerdictStatus.Uncertain : raw.status,
      claims,
      missingEvidence: forcedUncertain
        ? [...(raw.missingEvidence ?? []), forcedUncertain]
        : raw.missingEvidence,
    },
    rejected,
    hallucinatedCitations,
    clientGroundedClaims,
    forcedUncertain
  } as ValidationReport;
}
