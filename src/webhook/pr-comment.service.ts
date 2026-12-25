import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Octokit } from 'octokit';
import { GITHUB } from '../github/github.module.js';

const MARKER = '<!-- impact-analyzer:report -->';

/**
 * A report comment reduced to what identity and ordering require.
 */
type ReportComment = {
  id: number;
  body?: string | null
};

@Injectable()
export class PrCommentService {
  constructor(@Inject(GITHUB) private readonly gh: Octokit) { }

  private readonly log = new Logger(PrCommentService.name)

  /**
   * Publishes the report as a single pull-request comment, creating it once and updating it after.
   *
   * Identity is the marker, not a stored id: the comment must be findable after a restart, when
   * no in-process state survives. When several marked comments exist — two runs raced past the
   * lookup before either created — the oldest is kept and the rest removed, so the report never
   * forks into a live comment and an orphan.
   *
   * @param repo - Repository in `owner/name` form.
   * @param prNumber - Pull request whose comment is written.
   * @param body - Markdown to publish, without the marker.
   * @param headSha - Commit this report describes; when given, publication is skipped if the
   * pull request has moved on, so a superseded run cannot overwrite newer work.
   * @returns The action taken and the surviving comment id; `superseded` carries a null id.
   */
  async publish(repo: string, prNumber: number, body: string, headSha?: string) {
    const [owner, name] = repo.split('/');

    if (headSha) {
      const { data: pr } = await this.gh.rest.pulls.get({ owner, repo: name, pull_number: prNumber });
      if (pr.head.sha !== headSha) {
        return {
          action: 'superseded',
          id: null
        };
      }
    }

    const marked = `${MARKER}\n${body}`;
    const comments = this.mine(await this.listComments(owner, name, prNumber));
    const existing = comments[0];

    if (existing) {
      await this.dedupe(owner, name, comments, existing.id);
      await this.gh.rest.issues.updateComment({ owner, repo: name, comment_id: existing.id, body: marked });

      return {
        action: 'updated',
        id: existing.id
      };
    }

    const { data } = await this.gh.rest.issues.createComment({ owner, repo: name, issue_number: prNumber, body: marked });
    const all = this.mine(await this.listComments(owner, name, prNumber));
    await this.dedupe(owner, name, all, all[0]?.id ?? data.id);

    return all.some((c) => c.id === data.id) && all[0]?.id !== data.id
      ? { action: 'deduplicated', id: all[0].id }
      : { action: 'created', id: data.id };
  }

  /**
   * Removes marked comments other than the survivor.
   *
   * The survivor is the lowest id, which is also the first entry GitHub returns, so every later
   * lookup selects the same comment. Keeping any other would let runs update different comments.
   *
   * A failed deletion is logged, not thrown: cleanup must not fail a publication that succeeded.
   *
   * @param owner - Repository owner.
   * @param name - Repository name.
   * @param marked - Marked comments sorted by id ascending.
   * @param keepId - Id of the comment to preserve.
   * @returns Resolves once every extra comment is deleted or its deletion has failed.
   */
  private async dedupe(
    owner: string,
    name: string,
    marked: { id: number }[],
    keepId: number
  ): Promise<void> {
    for (const c of marked) {
      if (c.id === keepId) {
        continue;
      }

      await this.gh.rest.issues
        .deleteComment({ owner, repo: name, comment_id: c.id })
        .then(() => this.log.log(`removed duplicate report comment ${c.id}`))
        .catch((e) => this.log.warn(`cannot remove comment ${c.id}: ${e.message}`));
    }
  }

  /**
   * Selects report comments and normalizes their ids for ordering and API calls.
   *
   * Octokit types comment ids as number | bigint. Mixing bigint into arithmetic throws at
   * runtime and the comment endpoints accept only number, so the conversion happens here once
   * rather than at every comparison and call site.
   *
   * @param cs - Comments as returned by pagination, oldest first.
   * @returns Marked comments with numeric ids, sorted ascending so the first is the survivor.
   */
  private mine(cs: { id: number | bigint; body?: string | null }[]): ReportComment[] {
    return cs
      .filter((c) => c.body?.includes(MARKER))
      .map((c) => ({ id: Number(c.id), body: c.body }))
      .sort((a, b) => a.id - b.id);
  }

  /**
   * Fetches every comment on a pull request, following pagination.
   *
   * @param owner - Repository owner.
   * @param name - Repository name.
   * @param prNumber - Pull request whose comments are listed.
   * @returns All comments in creation order, oldest first; each call is a fresh request.
   */
  private listComments(owner: string, name: string, prNumber: number) {
    return this.gh.paginate(this.gh.rest.issues.listComments, { owner, repo: name, issue_number: prNumber, per_page: 100 });
  }
}
