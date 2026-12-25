import { Module } from "@nestjs/common";
import { ClientCorpusService } from "./client-corpus.service.js";
import { ProducerSemantics } from "./producer-semantics.js";
import { RetrievalController } from "./retrieval.controller.js";
import { VerdictService } from "./verdict.service.js";

@Module({
  controllers: [RetrievalController],
  providers: [ClientCorpusService, ProducerSemantics, VerdictService],
  exports: [ClientCorpusService, ProducerSemantics, VerdictService]
})
export class RetrievalModule { }
