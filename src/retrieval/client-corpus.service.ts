import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq, sql } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { Octokit } from 'octokit';
import { DB } from '../database/database.module.js';
import * as schema from '../database/schema.js';
import { clientChunks, indexRuns } from '../database/schema.js';
import { GITHUB } from '../github/github.module.js';
import { GitHubRepoSource } from '../indexing/github-repo-source.js';
import { chunkHtml, chunkTs, indexable } from './ts-chunker.js';

@Injectable()
export class ClientCorpusService {
  private readonly log = new Logger(ClientCorpusService.name);

  constructor(
    @Inject(DB) private readonly db: PostgresJsDatabase<typeof schema>,
    @Inject(GITHUB) private readonly gh: Octokit,
    private readonly config: ConfigService
  ) { }

  async ingest(runId: number) {
    const [run] = await this.db.select().from(indexRuns).where(eq(indexRuns.id, runId)).limit(1);

    if (!run) {
      throw new NotFoundException(`Run ${runId} not found`);
    }

    const [owner, repo] = run.repo.split('/');
    const source = new GitHubRepoSource(this.gh, owner, repo, run.commitSha);
    const root = this.config.getOrThrow<string>('CLIENT_ROOT');

    const files = (await source.listFiles()).filter((f) => f.startsWith(root) && (f.endsWith('.ts') || f.endsWith('.html')));

    const rows: {
      runId: number;
      path: string;
      symbol: string;
      startLine: number;
      endLine: number;
      body: string;
    }[] = [];

    for (const path of files) {
      const isHtml = path.endsWith('.html');
      const body = await source.readFile(path);

      for (const c of isHtml ? chunkHtml(body) : chunkTs(body)) {
        rows.push({
          runId,
          path,
          symbol: c.symbol,
          startLine: c.startLine,
          endLine: c.endLine,
          body: c.body
        });
      }
    }

    await this.db.delete(clientChunks).where(eq(clientChunks.runId, runId));

    if (rows.length) {
      await this.db.insert(clientChunks).values(
        rows.map((r) => ({ ...r, bodyTsv: sql`to_tsvector('simple', ${indexable(r.path, r.body)})` }))
      );
    }

    this.log.log(`client corpus: ${files.length} files, ${rows.length} chunks`);

    return {
      runId,
      files: files.length,
      chunks: rows.length
    };
  }

  async search(runId: number, q: string, limit = 20) {
    const terms = q.split(/[\s,]+/).map((t) => t.replace(/[^\w]/g, '')).filter(Boolean);

    if (!terms.length) {
      return [];
    }

    const tsq = terms.join(' | ');

    return this.db.execute(sql`
      select path,
             symbol,
             start_line as "startLine",
             end_line as "endLine",
             body,
             ts_rank(body_tsv, to_tsquery('simple', ${tsq}), 2) as rank
      from client_chunks
      where run_id = ${runId} and body_tsv @@ to_tsquery('simple', ${tsq})
      order by rank desc
      limit ${limit}
    `);
  }
}
