import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { ADJUDICATION_QUEUE, AdjudicationJob, ANALYSIS_QUEUE, AnalysisJob, jobId, prKey } from './jobs.js';

@Injectable()
export class QueueService {
  private readonly log = new Logger(QueueService.name);

  constructor(
    @InjectQueue(ANALYSIS_QUEUE) private readonly analysis: Queue,
    @InjectQueue(ADJUDICATION_QUEUE) private readonly adjudication: Queue
  ) { }

  /**
   * Enqueues analysis for a pull request, discarding queued work for older commits.
   *
   * A new push supersedes the previous one: waiting jobs for the same pull request are
   * removed so the model never spends minutes on a commit nobody will review. An already
   * running job cannot be removed safely; it stops itself at the next publication.
   *
   * @param data - Repository, pull request number and both commit SHAs.
   * @returns Resolves once the job is queued.
   */
  async enqueueAnalysis(data: AnalysisJob): Promise<void> {
    await this.supersede(this.analysis, data.repo, data.prNumber);
    await this.analysis.add('analyze', data, { jobId: jobId(data.repo, data.prNumber, data.headSha) });
    this.log.log(`queued analysis ${prKey(data.repo, data.prNumber)} @ ${data.headSha.slice(0, 7)}`);
  }

  /**
   * Enqueues adjudication after the deterministic comment is already published.
   *
   * @param data - Head run, carried graph section and the schema diff to adjudicate.
   * @returns Resolves once the job is queued.
   */
  async enqueueAdjudication(data: AdjudicationJob): Promise<void> {
    await this.supersede(this.adjudication, data.repo, data.prNumber);
    await this.adjudication.add('adjudicate', data, { jobId: jobId(data.repo, data.prNumber, data.headSha) });
  }

  /**
   * Removes not-yet-started jobs belonging to the same pull request.
   *
   * @param queue - Queue to scan.
   * @param repo - Repository in `owner/name` form.
   * @param prNumber - Pull request number.
   * @returns Resolves once every matching waiting or delayed job is removed.
   */
  private async supersede(queue: Queue, repo: string, prNumber: number): Promise<void> {
    const key = prKey(repo, prNumber);
    const jobs = await queue.getJobs(['waiting', 'delayed']);

    for (const j of jobs) {
      if (j.data?.repo === repo && j.data?.prNumber === prNumber) {
        await j.remove().catch((e) => this.log.warn(`cannot remove ${j.id}: ${e.message}`));
        this.log.log(`superseded ${key} job ${j.id}`);
      }
    }
  }
}
