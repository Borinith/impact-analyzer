import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrCommentService } from '../src/webhook/pr-comment.service.js';

const MARKER = '<!-- impact-analyzer:report -->';

/** Synthetic commit ids: these tests never reach GitHub, so a real id would imply a dependency. */
const HEAD = 'a'.repeat(40);
const MOVED = 'b'.repeat(40);

/**
 * Builds a comment stub as GitHub would return it.
 *
 * @param id - Comment id; ordering by id decides which report survives deduplication.
 * @param body - Comment body; only bodies containing the marker are treated as reports.
 * @returns A comment stub with numeric id and body.
 */
const comment = (id: number, body: string) => ({ id, body });

/**
 * Builds an Octokit stub exposing only the surface PrCommentService uses.
 *
 * Parameter types are declared for the fields the assertions read, so `mock.calls` is typed and no
 * cast is needed. Without them the calls are empty tuples and a cast would hide a wrong shape.
 *
 * @param pages - Successive comment lists returned by paginate. The create path lists twice: once
 * before creating and once after, which is where a duplicate race becomes visible.
 * @param headSha - Current head reported by pulls.get, used by the supersession guard.
 * @returns A client stub with spies on every call the service makes.
 */
const octokit = (pages: { id: number; body: string }[][], headSha = HEAD) => ({
  paginate: vi.fn(),
  rest: {
    pulls: { get: vi.fn(async () => ({ data: { head: { sha: headSha } } })) },
    issues: {
      listComments: vi.fn(),
      createComment: vi.fn(async (_args: { body: string }) => ({ data: { id: 99 } })),
      updateComment: vi.fn(async (_args: { comment_id: number; body: string }) => ({})),
      deleteComment: vi.fn(async (_args: { comment_id: number }) => ({}))
    }
  },
  init() {
    const last = pages.at(-1) ?? [];
    this.paginate.mockResolvedValue(last);

    for (const p of pages) {
      this.paginate.mockResolvedValueOnce(p);
    }

    return this;
  }
});

describe('prCommentService', () => {
  let gh: ReturnType<typeof octokit>;
  let service: PrCommentService;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  const build = (pages: { id: number; body: string }[][], headSha = HEAD) => {
    gh = octokit(pages, headSha).init();
    service = new PrCommentService(gh as any);

    return service;
  };

  it('Publishes nothing when the pull request has moved past the analyzed commit', async () => {
    build([[]], MOVED);

    const result = await service.publish('owner/name', 3, 'body', HEAD);

    expect(result).toEqual({ action: 'superseded', id: null });
    expect(gh.rest.issues.createComment).not.toHaveBeenCalled();
    expect(gh.rest.issues.updateComment).not.toHaveBeenCalled();
  });

  it('Skips the head check when no commit is supplied', async () => {
    build([[]]);

    await service.publish('owner/name', 3, 'body');

    expect(gh.rest.pulls.get).not.toHaveBeenCalled();
  });

  it('Creates a comment when none carries the marker', async () => {
    build([[], [comment(99, `${MARKER}\nbody`)]]);

    const result = await service.publish('owner/name', 3, 'body', HEAD);

    expect(result).toEqual({ action: 'created', id: 99 });
    expect(gh.rest.issues.updateComment).not.toHaveBeenCalled();
  });

  it('Prepends the marker so the next run can find its own comment', async () => {
    build([[], [comment(99, `${MARKER}\nbody`)]]);

    await service.publish('owner/name', 3, 'body', HEAD);

    const sent = gh.rest.issues.createComment.mock.calls[0][0] as any;
    expect(sent.body.startsWith(MARKER)).toBe(true);
    expect(sent.body).toContain('body');
  });

  it('Updates the existing report instead of creating a second one', async () => {
    build([[comment(50, `${MARKER}\nold`)]]);

    const result = await service.publish('owner/name', 3, 'new', HEAD);

    expect(result).toEqual({ action: 'updated', id: 50 });
    expect(gh.rest.issues.createComment).not.toHaveBeenCalled();
    expect(gh.rest.issues.updateComment).toHaveBeenCalledOnce();
  });

  it('Never touches a comment without the marker', async () => {
    build([[comment(10, 'a human review comment'), comment(50, `${MARKER}\nold`)]]);

    await service.publish('owner/name', 3, 'new', HEAD);

    expect(gh.rest.issues.deleteComment).not.toHaveBeenCalled();
    const updated = gh.rest.issues.updateComment.mock.calls[0][0] as any;
    expect(updated.comment_id).toBe(50);
  });

  it('Keeps the lowest id when several reports exist and removes the rest', async () => {
    build([[comment(90, `${MARKER}\nb`), comment(50, `${MARKER}\na`)]]);

    const result = await service.publish('owner/name', 3, 'new', HEAD);

    expect(result).toEqual({ action: 'updated', id: 50 });
    expect(gh.rest.issues.deleteComment).toHaveBeenCalledOnce();
    expect((gh.rest.issues.deleteComment.mock.calls[0][0] as any).comment_id).toBe(90);
  });

  it('Removes its own comment when a concurrent run created an earlier one', async () => {
    build([[], [comment(50, `${MARKER}\ntheirs`), comment(99, `${MARKER}\nours`)]]);

    const result = await service.publish('owner/name', 3, 'ours', HEAD);

    expect(result).toEqual({ action: 'deduplicated', id: 50 });
    expect((gh.rest.issues.deleteComment.mock.calls[0][0] as any).comment_id).toBe(99);
  });

  it('Still reports success when a duplicate cannot be deleted', async () => {
    build([[comment(50, `${MARKER}\na`), comment(90, `${MARKER}\nb`)]]);
    gh.rest.issues.deleteComment.mockRejectedValue(new Error('403'));

    const result = await service.publish('owner/name', 3, 'new', HEAD);

    expect(result).toEqual({ action: 'updated', id: 50 });
    expect(gh.rest.issues.updateComment).toHaveBeenCalledOnce();
  });

  it('Lists comments once when updating an existing report', async () => {
    build([[comment(50, `${MARKER}\nold`)]]);

    await service.publish('owner/name', 3, 'new', HEAD);

    expect(gh.paginate).toHaveBeenCalledTimes(1);
  });
});
