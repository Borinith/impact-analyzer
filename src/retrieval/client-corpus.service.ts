import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq, sql } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { Octokit } from 'octokit';
import { DB } from '../database/database.module.js';
import * as schema from '../database/schema.js';
import { clientChunks, indexRuns, nodes } from '../database/schema.js';
import { GITHUB } from '../github/github.module.js';
import { GitHubRepoSource } from '../indexing/github-repo-source.js';
import { assembleContext, budgetChars, dropRedundantParents, parseTerms, RetrievedChunk } from './context-builder.js';
import { chunkHtml, chunkTs, indexable } from './ts-chunker.js';

@Injectable()
export class ClientCorpusService {
  private readonly log = new Logger(ClientCorpusService.name);

  constructor(
    @Inject(DB) private readonly db: PostgresJsDatabase<typeof schema>,
    @Inject(GITHUB) private readonly gh: Octokit,
    private readonly config: ConfigService
  ) { }

  /**
   * Resolves an index run into a repository source pinned to its commit.
   *
   * Shared by ingestion and file listing so both observe the same snapshot; a
   * verdict must never see files from a different commit than the indexed graph.
   *
   * @param runId - Index run whose repo and commit identify the snapshot.
   * @returns Source bound to that exact commit.
   * @throws NotFoundException if the run does not exist.
   */
  private async sourceFor(runId: number): Promise<GitHubRepoSource> {
    const run = await this.runRow(runId);
    const [owner, repo] = run.repo.split('/');

    return new GitHubRepoSource(this.gh, owner, repo, run.commitSha);
  }

  /**
   * Returns the producer repository recorded on an index run.
   *
   * Used to select standing producer behavior, which is authored per repository rather
   * than per change.
   *
   * @param runId - Index run to resolve.
   * @returns Repository in `owner/name` form.
   * @throws NotFoundException if the run does not exist.
   */
  async runRepo(runId: number): Promise<string> {
    return (await this.runRow(runId)).repo;
  }

  /**
   * Reads one index run row, failing loudly when it does not exist.
   *
   * Shared by source construction, file listing and repository lookup so every caller
   * observes the same snapshot and the same error, rather than each repeating the query
   * and inventing its own failure mode.
   *
   * @param runId - Index run to read.
   * @returns The run row, carrying the repository and the commit SHA.
   * @throws NotFoundException if no run has this identifier.
   */
  private async runRow(runId: number): Promise<typeof indexRuns.$inferSelect> {
    const [run] = await this.db.select().from(indexRuns).where(eq(indexRuns.id, runId)).limit(1);

    if (!run) {
      throw new NotFoundException(`Run ${runId} not found`);
    }

    return run;
  }

  /**
   * Lists every repository-relative path in the indexed snapshot.
   *
   * Needed for stack detection: the decisive signal (`angular.json`) lives outside
   * the client root and is not part of the corpus, so it cannot be inferred from
   * stored chunks.
   *
   * @param runId - Index run identifying the snapshot.
   * @returns All blob paths, unfiltered, with original casing preserved.
   * @throws NotFoundException if the run does not exist.
   */
  async listFiles(runId: number): Promise<string[]> {
    return (await this.sourceFor(runId)).listFiles();
  }

  /**
   * Collects the file paths the deterministic graph already knows about.
   *
   * The validator uses this to tell client-grounded evidence from graph-only
   * evidence: a claim citing a file outside this set is something static analysis
   * could not have produced, which is the whole point of the retrieval block.
   *
   * @param runId - Index run identifying the graph snapshot.
   * @returns Distinct non-null node file paths; empty set if the graph has none.
   */
  async graphFiles(runId: number): Promise<Set<string>> {
    const rows = await this.db.selectDistinct({ file: nodes.file }).from(nodes).where(eq(nodes.runId, runId));
    return new Set(rows.map((r) => r.file).filter((f): f is string => f !== null));
  }

  /**
   * Reports whether a run already has an indexed client corpus.
   *
   * A run is pinned to a commit SHA, so its corpus cannot change. Re-indexing an already
   * indexed run repeats GitHub calls and parsing for an identical result.
   *
   * @param runId - Index run to check.
   * @returns True when at least one chunk exists; existence is checked with LIMIT 1.
   */
  async hasCorpus(runId: number): Promise<boolean> {
    const [row] = await this.db
      .select({ id: clientChunks.id })
      .from(clientChunks)
      .where(eq(clientChunks.runId, runId))
      .limit(1);
    return row !== undefined;
  }

  async ingest(runId: number) {
    const source = await this.sourceFor(runId);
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
    const terms = parseTerms(q);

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

  /**
   * Builds the LLM context for a query: search, deduplicate, then pack to budget.
   *
   * The budget is derived from the configured model window rather than hardcoded,
   * so switching to a smaller window shrinks the context instead of silently
   * overflowing it. An explicit `maxChars` overrides the derivation for experiments.
   *
   * @param runId - Index run identifying the snapshot; corpus and graph share it.
   * @param q - Raw query, sanitized internally via {@link parseTerms}.
   * @param maxChars - Optional override of the derived character budget.
   * @returns Terms, rendered character total, budget, packed chunks and dropped identifiers.
   */
  async buildContext(runId: number, q: string, maxChars?: number) {
    const budget = maxChars ?? budgetChars({
      contextTokens: Number(this.config.getOrThrow('LLM_CONTEXT_TOKENS')),
      outputReserve: Number(this.config.getOrThrow('LLM_OUTPUT_RESERVE')),
      promptOverheadTokens: Number(this.config.getOrThrow('LLM_PROMPT_OVERHEAD_TOKENS')),
      charsPerToken: Number(this.config.getOrThrow('LLM_CHARS_PER_TOKEN'))
    });

    const root = this.config.getOrThrow<string>('CLIENT_ROOT');
    const terms = parseTerms(q);
    const rows = (await this.search(runId, q, 100)) as unknown as RetrievedChunk[];
    const { chunks, chars, dropped } = assembleContext(dropRedundantParents(rows, terms), budget, root);

    return {
      budget,
      terms,
      chunks,
      chars,
      dropped: dropped.map((c) => ({ path: c.path, symbol: c.symbol, startLine: c.startLine }))
    };
  }
}
