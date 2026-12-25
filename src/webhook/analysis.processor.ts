import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { AnalysisService } from '../graph/analysis.service.js';
import { ReportService } from '../graph/report.service.js';
import { IndexingService } from '../indexing/indexing.service.js';
import { ANALYSIS_QUEUE, AnalysisJob } from './jobs.js';
import { PrCommentService } from './pr-comment.service.js';
import { QueueService } from './queue.service.js';

@Processor(ANALYSIS_QUEUE, { concurrency: 3 })
export class AnalysisProcessor extends WorkerHost {
  private readonly log = new Logger(AnalysisProcessor.name);

  constructor(
    private readonly analysis: AnalysisService,
    private readonly report: ReportService,
    private readonly indexing: IndexingService,
    private readonly comments: PrCommentService,
    private readonly queue: QueueService
  ) { super(); }

  /**
   * Indexes both snapshots, publishes the deterministic comment, then queues adjudication.
   *
   * The graph section is published before any model call so the reviewer sees impact within
   * the indexing time rather than after one model call per changed schema.
   *
   * @param job - Analysis job carrying repository, pull request number and both SHAs.
   * @returns Resolves once the comment is published and adjudication is queued.
   */
  async process(job: Job<AnalysisJob>): Promise<void> {
    const { repo, prNumber, baseSha, headSha } = job.data;

    const base = await this.indexing.run(baseSha);
    const head = await this.indexing.run(headSha);
    const result = await this.analysis.analyze(base.runId, head.runId);
    const graphMd = this.report.render(result);

    const published = await this.comments.publish(repo, prNumber, `${graphMd}\n\n_Adjudication in progress…_`, headSha);

    if (published.action === 'superseded') {
      return;
    }

    await this.queue.enqueueAdjudication({
      repo,
      prNumber,
      headSha,
      headRunId: head.runId,
      graphMd,
      schemaDiff: result.schemaDiff
    });

    this.log.log(`PR #${prNumber}: graph comment ${published.action}`);
  }
}
