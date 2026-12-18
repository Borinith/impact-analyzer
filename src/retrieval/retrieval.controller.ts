import { Body, Controller, Get, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ClientCorpusService } from "./client-corpus.service.js";
import { VerdictService } from './verdict.service.js';

@Controller('retrieval')
export class RetrievalController {
  constructor(
    private readonly corpus: ClientCorpusService,
    private readonly verd: VerdictService
  ) { }

  @Post('ingest')
  ingest(@Query('run', ParseIntPipe) run: number) {
    return this.corpus.ingest(run);
  }

  @Get('search')
  search(@Query('run', ParseIntPipe) run: number, @Query('q') q: string) {
    return this.corpus.search(run, q);
  }

  @Get('context')
  context(@Query('run', ParseIntPipe) run: number, @Query('q') q: string, @Query('budget') budget?: string) {
    return this.corpus.buildContext(run, q, Number(budget ?? 24000));
  }

  /**
   * Requests a verdict for a contract change against an indexed snapshot.
   *
   * @param body.runId - Index run identifying the snapshot; corpus and graph share it.
   * @param body.affected - Identifiers changed by the diff; each must be adjudicated.
   * @param body.anchors - Extra retrieval terms, typically the schema name; not required in claims.
   * @param body.facts - Contract diff plus producer semantics, treated as ground truth.
   * @returns Validation report, raw output, reasoning diagnostics, finish reason and usage.
   */
  @Post('verdict')
  verdict(@Body() body: { runId: number, affected: string[], anchors: string[], facts: string }) {
    return this.verd.verdictFor(body.runId, body.affected, body.anchors, body.facts);
  }
}
