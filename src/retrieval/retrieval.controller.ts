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
   * @param body.runId - Index run of the head snapshot.
   * @param body.query - Affected identifiers, space or comma separated.
   * @param body.facts - Contract diff summary produced by static analysis.
   * @returns Validated verdict with citations, plus raw output and token usage.
   */
  @Post('verdict')
  verdict(@Body() body: { runId: number; query: string; facts: string }) {
    return this.verd.verdictFor(body.runId, body.query, body.facts);
  }
}
