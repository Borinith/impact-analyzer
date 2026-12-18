import { Body, Controller, Get, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ContractChange } from '../graph/contract-change.js';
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
   * Requests a verdict for one contract change against an indexed consumer snapshot.
   *
   * The change is passed as a single object rather than loose fields so that its facts,
   * affected identifiers and standing behavior cannot come from different changes.
   *
   * @param body.runId - Index run of the consumer snapshot.
   * @param body.change - Adjudicable unit: schema anchor, affected identifiers, new-change facts and standing producer behavior.
   * @returns Validated verdict with citations, plus raw output, reasoning diagnostics, finish reason and token usage.
   */
  @Post('verdict')
  verdict(@Body() body: { runId: number; change: ContractChange }) {
    return this.verd.verdictFor(body.runId, body.change);
  }
}
