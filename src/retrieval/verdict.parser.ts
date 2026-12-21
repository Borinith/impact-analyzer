import { Citation, Claim, Verdict, VerdictStatus } from './verdict.schema.js';

/**
 * Extracts candidate JSON payloads from raw model output.
 *
 * Fenced blocks come first: they are the model's explicit answer channel. Then
 * every brace-balanced object is offered. String literals are tracked so braces
 * inside claim text cannot corrupt the depth count.
 *
 * A greedy first-brace-to-last-brace match is unusable: prose such as
 * "builds { id, name } only" precedes the answer and would swallow it.
 *
 * @param raw - Raw assistant text, possibly prose plus a fenced payload.
 * @returns Candidate payloads in preference order; empty when none are found.
 */
function jsonCandidates(raw: string): string[] {
  const out: string[] = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/g;
  let m: RegExpExecArray | null;

  while ((m = fence.exec(raw)) !== null) {
    out.push(m[1].trim());
  }

  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== '{') {
      continue;
    }

    let depth = 0, inStr = false, esc = false;

    for (let j = i; j < raw.length; j++) {
      const ch = raw[j];

      if (inStr) {
        if (esc) {
          esc = false;
        }
        else if (ch === '\\') {
          esc = true;
        }
        else if (ch === '"') {
          inStr = false;
        }

        continue;
      }

      if (ch === '"') {
        inStr = true;
        continue;
      }
      if (ch === '{') {
        depth++;
      }
      else if (ch === '}') {
        depth--;

        if (depth === 0) {
          out.push(raw.slice(i, j + 1));
          break;
        }
      }
    }
  }

  return out;
}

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
  for (const candidate of jsonCandidates(raw)) {
    let o: any;

    try {
      o = JSON.parse(candidate);
    }
    catch {
      continue;
    }

    if (!Object.values(VerdictStatus).includes(o?.status) || !Array.isArray(o?.claims)) {
      continue;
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
      ? o.missingEvidence.map((s: any) =>
        typeof s === 'string'
          ? s
          : typeof s?.text === 'string'
            ? s.text
            : null)
        .filter((s: string | null): s is string => s !== null)
      : [];

    return {
      status: o.status,
      claims,
      missingEvidence
    } as Verdict;
  }

  return null;
}
