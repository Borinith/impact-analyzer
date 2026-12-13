import { Module } from "@nestjs/common";
import { ClientCorpusService } from "./client-corpus.service.js";
import { RetrievalController } from "./retrieval.controller.js";

@Module({
  controllers: [RetrievalController],
  providers: [ClientCorpusService],
  exports: [ClientCorpusService],
})
export class RetrievalModule { }
