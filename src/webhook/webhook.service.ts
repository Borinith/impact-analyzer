import { Injectable } from '@nestjs/common';
import { QueueService } from './queue.service.js';

@Injectable()
export class WebhookService {
  constructor(private readonly queue: QueueService) { }

  /**
   * Accepts a pull request event by queueing it, never by doing the work inline.
   *
   * Durability is the reason: indexing and adjudication both outlive a process, and an
   * in-process promise is lost on restart with no record that work was ever requested.
   *
   * @param payload - GitHub pull_request event body.
   * @returns Resolves once the job is durably queued.
   */
  async handlePullRequest(payload: any): Promise<void> {
    const pr = payload.pull_request;
    await this.queue.enqueueAnalysis({
      repo: payload.repository.full_name,
      prNumber: pr.number,
      baseSha: pr.base.sha,
      headSha: pr.head.sha
    });
  }
}
