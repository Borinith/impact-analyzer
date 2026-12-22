import type { RenderInput } from './verdict.renderer.js';
import { VerdictStatus } from './verdict.schema.js';

/**
 * One schema's adjudication, with the scope needed to render its section.
 */
export type ChangeResult = {
  schema: string;
  affected: string[];
  report: RenderInput;
};

/**
 * Combines per-schema statuses into one overall status.
 *
 * Precedence is breaking > uncertain > safe, and it follows from the asymmetric error
 * cost. A known break must not be masked by neighbouring safe verdicts, and an unknown
 * must never be reported as safe: silence about one schema would read as approval of it.
 *
 * An empty set means nothing adjudicable changed, which is safe - not uncertain, since
 * there is no unanswered question.
 *
 * @param statuses Statuses of every adjudicated schema; order is irrelevant.
 * @returns The highest-precedence status, or safe when the input is empty.
 */
export function overallStatus(statuses: VerdictStatus[]): VerdictStatus {
  if (statuses.includes(VerdictStatus.Breaking)) {
    return VerdictStatus.Breaking;
  }
  else if (statuses.includes(VerdictStatus.Uncertain)) {
    return VerdictStatus.Uncertain;
  }

  return VerdictStatus.Safe;
}
