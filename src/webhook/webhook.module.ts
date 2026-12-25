import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { GithubModule } from '../github/github.module.js';
import { GraphModule } from '../graph/graph.module.js';
import { IndexingModule } from '../indexing/indexing.module.js';
import { RetrievalModule } from '../retrieval/retrieval.module.js';
import { AdjudicationProcessor } from './adjudication.processor.js';
import { AnalysisProcessor } from './analysis.processor.js';
import { ADJUDICATION_QUEUE, ANALYSIS_QUEUE, JOB_DEFAULTS } from './jobs.js';
import { PrCommentService } from './pr-comment.service.js';
import { QueueService } from './queue.service.js';
import { WebhookController } from './webhook.controller.js';
import { WebhookService } from './webhook.service.js';

@Module({
  imports: [
    BullModule.registerQueue(
      {
        name: ANALYSIS_QUEUE,
        defaultJobOptions: JOB_DEFAULTS
      },
      {
        name: ADJUDICATION_QUEUE,
        defaultJobOptions: { ...JOB_DEFAULTS, removeOnComplete: 20, removeOnFail: 20 },
      }
    ),
    GithubModule,
    GraphModule,
    IndexingModule,
    RetrievalModule
  ],
  controllers: [WebhookController],
  providers: [AdjudicationProcessor, AnalysisProcessor, PrCommentService, QueueService, WebhookService]
})
export class WebhookModule { }
