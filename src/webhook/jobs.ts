import { SchemaDiff } from '../graph/graph.service.js';

export const ANALYSIS_QUEUE = 'impact-analysis';
export const ADJUDICATION_QUEUE = 'impact-adjudication';

/**
 * Defaults applied to every job unless the add() call overrides them.
 */
export const JOB_DEFAULTS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: 100,
  removeOnFail: 100
};

/**
 * Everything needed to index both snapshots and publish the deterministic section.
 */
export type AnalysisJob = {
  repo: string;
  prNumber: number;
  baseSha: string;
  headSha: string;
};

/**
 * Minimal payload for adjudication; the graph section is carried, not recomputed.
 */
export type AdjudicationJob = {
  repo: string;
  prNumber: number;
  headSha: string;
  headRunId: number;
  graphMd: string;
  schemaDiff: SchemaDiff[];
};

/**
 * Identifies the pull request a job belongs to, independent of its commit.
 *
 * @param repo - Repository in `owner/name` form.
 * @param prNumber - Pull request number.
 * @returns Key used to find and supersede jobs for the same pull request.
 */
export const prKey = (repo: string, prNumber: number) => `${repo}#${prNumber}`;

/**
 * Builds a BullMQ-safe job id.
 *
 * Colons are separators in BullMQ keys and are rejected in custom ids, so components are
 * joined with dashes. Including the SHA makes GitHub's webhook retries idempotent.
 *
 * @param repo - Repository in `owner/name` form.
 * @param prNumber - Pull request number.
 * @param sha - Head commit the job analyses.
 * @returns A job id unique per pull request and commit.
 */
export const jobId = (repo: string, prNumber: number, sha: string) =>
  `${repo.replace('/', '-')}-${prNumber}-${sha}`;
