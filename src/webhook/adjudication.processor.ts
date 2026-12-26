import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { toContractChanges } from '../graph/contract-change.js';
import { ClientCorpusService } from '../retrieval/client-corpus.service.js';
import { ProducerSemantics } from '../retrieval/producer-semantics.js';
import { ChangeResult } from '../retrieval/verdict.aggregate.js';
import { renderCheckReport, RenderInput } from '../retrieval/verdict.renderer.js';
import { VerdictStatus } from '../retrieval/verdict.schema.js';
import { VerdictService } from '../retrieval/verdict.service.js';
import { ADJUDICATION_QUEUE, AdjudicationJob } from './jobs.js';
import { PrCommentService } from './pr-comment.service.js';

@Processor(ADJUDICATION_QUEUE, { concurrency: 1 })
export class AdjudicationProcessor extends WorkerHost {
  private readonly log = new Logger(AdjudicationProcessor.name);

  constructor(
    private readonly corpus: ClientCorpusService,
    private readonly semantics: ProducerSemantics,
    private readonly verdicts: VerdictService,
    private readonly comments: PrCommentService
  ) { super(); }

  /**
   * Adjudicates schema changes one at a time, republishing after each result.
   *
   * Concurrency is one because a local model serves a single request at a time; parallel
   * calls would contend for the same context window and memory.
   *
   * Completed verdicts are stored as job progress, so a restart or retry resumes instead of
   * repeating finished model calls. Without this a crash at change seven of ten would redo
   * an hour of work — the loss the queue exists to prevent.
   *
   * A failed change becomes an uncertain verdict rather than aborting the run: an
   * unadjudicated change is reported, never silently skipped.
   *
   * @param job - Adjudication job carrying the head run, graph section and schema diff.
   * @returns Resolves once every change is published, or the run is superseded.
   */
  async process(job: Job<AdjudicationJob>): Promise<void> {
    const { repo, prNumber, headSha, headRunId, graphMd, schemaDiff } = job.data;
    const ctx = { repo, commitSha: headSha };

    const { changes, skipped } = toContractChanges(schemaDiff, this.semantics.forRepo(repo));
    await this.corpus.ingest(headRunId);

    const results: ChangeResult[] = Array.isArray(job.progress)
      ? [...(job.progress as ChangeResult[])]
      : [];

    const done = new Set(results.map((r) => r.schema));

    if (done.size) {
      this.log.log(`resuming with ${done.size} verdict(s) already completed`);
    }

    for (const [i, change] of changes.entries()) {
      if (done.has(change.schema)) {
        continue;
      }

      let report: RenderInput;
      try {
        const full = await this.verdicts.verdictFor(headRunId, change);
        report = full;

        this.log.log(
          `${change.schema}: ${full.verdict.status}`
          + ` · grounded=${full.clientGroundedClaims}`
          + ` · uncovered=[${full.uncoveredTerms.join(',')}]`
          + ` · repaired=${full.resolvedCitations.length}`
          + ` · chars=${full.chars}`
          + (full.hallucinatedCitations.length
            ? ` · rejected=${full.hallucinatedCitations.map((c) => `${c.path}:${c.line}`).join(' | ')}`
            : ' · rejected=0')
          + (full.forcedUncertain ? ` · forced=${full.forcedUncertain}` : '')
        );

        this.log.debug(`${change.schema} facts: ${change.facts}`);
      } catch (err) {
        const reason = (err as Error).message;
        this.log.error(`${change.schema}: ${reason}`);

        report = {
          verdict: { status: VerdictStatus.Uncertain, claims: [], missingEvidence: [reason] },
          uncoveredTerms: change.affected,
          forcedUncertain: reason,
          hallucinatedCitations: [],
          clientGroundedClaims: 0,
          citationPrecision: null
        };
      }

      results.push({ schema: change.schema, affected: change.affected, report });
      await job.updateProgress(results);

      const pending = changes.slice(i + 1).map((c) => c.schema);
      const published = await this.comments.publish(repo, prNumber, `${graphMd}\n\n${renderCheckReport(results, skipped, ctx, pending)}`, headSha);

      if (published.action === 'superseded') {
        this.log.log(`PR #${prNumber}: superseded, stopping`);
        return;
      }
    }

    if (!changes.length) {
      await this.comments.publish(repo, prNumber, `${graphMd}\n\n${renderCheckReport([], skipped, ctx)}`, headSha);
    }
  }
}
