import { Citation, Claim, Verdict, VerdictStatus } from './verdict.schema.js';

/**
 * Parses raw model output into a well-typed verdict, or rejects it.
 *
 * Tolerates prose and code fences around the JSON by extracting the outermost
 * object. Returns null when the status is unknown or the payload is not JSON;
 * the caller then degrades to `uncertain` instead of failing the pipeline.
 *
 * Malformed citations are deliberately **kept**, with a coerced path and a
 * possibly-NaN line, rather than dropped here. The validator rejects them and
 * counts them as hallucinations; silently discarding them would understate the
 * hallucination rate, which is a metric we rely on.
 *
 * @param raw - Raw assistant text, possibly wrapped in prose or a code fence.
 * @returns Normalized verdict, or null when no usable verdict object is present.
 */
export function parseVerdict(raw: string): Verdict | null {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) {
    return null;
  }

  let o: any;

  try {
    o = JSON.parse(m[0]);
  } catch {
    return null;
  }

  if (!Object.values(VerdictStatus).includes(o?.status) || !Array.isArray(o?.claims)) {
    return null;
  }

  const claims: Claim[] = o.claims.map((c: any) => {
    const list: any[] = Array.isArray(c?.citations) ? c.citations : [];
    const citations: Citation[] = list.map((x) => ({ path: String(x?.path ?? ''), line: Number(x?.line) }));
    return {
      text: typeof c?.text === 'string' ? c.text : '',
      citations
    };
  });

  const missingEvidence = Array.isArray(o?.missingEvidence)
    ? o.missingEvidence.filter((s: unknown) => typeof s === 'string')
    : undefined;

  return {
    status: o.status,
    claims,
    missingEvidence
  };
}
