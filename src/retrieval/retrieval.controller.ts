import { Controller, Get, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ClientCorpusService } from "./client-corpus.service.js";

@Controller('retrieval')
export class RetrievalController {
  constructor(private readonly corpus: ClientCorpusService) { }

  @Post('ingest')
  ingest(@Query('run', ParseIntPipe) run: number) {
    return this.corpus.ingest(run);
  }

  @Get('search')
  search(@Query('run', ParseIntPipe) run: number, @Query('q') q: string) {
    return this.corpus.search(run, q);
  }
}
