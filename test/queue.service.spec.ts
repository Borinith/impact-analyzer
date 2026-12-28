import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdjudicationJob, AnalysisJob } from '../src/webhook/jobs.js';
import { QueueService } from '../src/webhook/queue.service.js';

/** Synthetic commit ids: these tests never reach GitHub, so a real id would imply a dependency. */
const SHA = 'a'.repeat(40);

/**
 * Builds a queued job stub carrying the identity fields supersession reads.
 *
 * @param id - Job id, used only to identify the stub in assertions.
 * @param repo - Repository the job belongs to.
 * @param prNumber - Pull request the job belongs to.
 * @returns A stub with a spy on remove, so removal can be asserted or made to fail.
 */
const job = (id: string, repo: string, prNumber: number) => ({
  id,
  data: { repo, prNumber },
  remove: vi.fn(async () => undefined)
});

/**
 * Builds a queue stub exposing only the surface QueueService uses.
 *
 * @param jobs - Jobs returned by getJobs, standing in for waiting and delayed work.
 * @returns A queue stub with spies on getJobs and add.
 */
const queue = (jobs: ReturnType<typeof job>[] = []) => ({
  getJobs: vi.fn(async (_states?: string[]) => jobs),
  add: vi.fn(async (_name: string, _data: unknown, _opts: { jobId: string }) => ({ id: 'added' })),
});

const analysisJob = (over: Partial<AnalysisJob> = {}): AnalysisJob => ({
  repo: 'owner/name', prNumber: 3, baseSha: 'b'.repeat(40), headSha: SHA, ...over
});

describe('queueService', () => {
  let analysis: ReturnType<typeof queue>;
  let adjudication: ReturnType<typeof queue>;
  let service: QueueService;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    analysis = queue();
    adjudication = queue();
    service = new QueueService(analysis as any, adjudication as any);
  });

  afterEach(() => vi.restoreAllMocks());

  it('Removes waiting work for the same pull request before adding', async () => {
    const stale = job('old', 'owner/name', 3);
    analysis = queue([stale]);
    service = new QueueService(analysis as any, adjudication as any);

    await service.enqueueAnalysis(analysisJob());

    expect(stale.remove).toHaveBeenCalledOnce();
    expect(analysis.add).toHaveBeenCalledOnce();
  });

  it('Leaves another pull request untouched', async () => {
    const other = job('other', 'owner/name', 4);
    analysis = queue([other]);
    service = new QueueService(analysis as any, adjudication as any);

    await service.enqueueAnalysis(analysisJob());

    expect(other.remove).not.toHaveBeenCalled();
  });

  it('Treats repository and number together as identity', async () => {
    const sameNumberOtherRepo = job('elsewhere', 'other/repo', 3);
    analysis = queue([sameNumberOtherRepo]);
    service = new QueueService(analysis as any, adjudication as any);

    await service.enqueueAnalysis(analysisJob());

    expect(sameNumberOtherRepo.remove).not.toHaveBeenCalled();
  });

  it('Scans only waiting and delayed, never active work', async () => {
    await service.enqueueAnalysis(analysisJob());

    expect(analysis.getJobs).toHaveBeenCalledWith(['waiting', 'delayed']);
  });

  it('Identifies a job by repository, number and head commit', async () => {
    await service.enqueueAnalysis(analysisJob());

    expect(analysis.add).toHaveBeenCalledWith('analyze', analysisJob(), { jobId: `owner-name-3-${SHA}` });
  });

  it('Builds a job id BullMQ accepts: no slash and no colon', async () => {
    await service.enqueueAnalysis(analysisJob());

    const id = analysis.add.mock.calls[0][2].jobId as string;
    expect(id).not.toContain('/');
    expect(id).not.toContain(':');
  });

  it('Still queues when a stale job cannot be removed', async () => {
    const stuck = job('stuck', 'owner/name', 3);
    stuck.remove.mockRejectedValue(new Error('job is locked'));
    analysis = queue([stuck]);
    service = new QueueService(analysis as any, adjudication as any);

    await service.enqueueAnalysis(analysisJob());

    expect(analysis.add).toHaveBeenCalledOnce();
  });

  it('Routes adjudication to its own queue', async () => {
    const stale = job('old-verdict', 'owner/name', 3);
    adjudication = queue([stale]);
    service = new QueueService(analysis as any, adjudication as any);

    const data: AdjudicationJob = {
      repo: 'owner/name', prNumber: 3, headSha: SHA, headRunId: 187, graphMd: '## Change Impact',
      schemaDiff: []
    };
    await service.enqueueAdjudication(data);

    expect(stale.remove).toHaveBeenCalledOnce();
    expect(analysis.add).not.toHaveBeenCalled();
    expect(adjudication.add).toHaveBeenCalledWith('adjudicate', data, { jobId: `owner-name-3-${SHA}` });
  });
});
