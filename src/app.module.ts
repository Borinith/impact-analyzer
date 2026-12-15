import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { DatabaseModule } from './database/database.module.js';
import { GithubModule } from './github/github.module.js';
import { GraphModule } from './graph/graph.module.js';
import { IndexingModule } from './indexing/indexing.module.js';
import { LlmModule } from './llm/llm.module.js';
import { RetrievalModule } from './retrieval/retrieval.module.js';
import { WebhookModule } from './webhook/webhook.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DatabaseModule,
    GithubModule,
    GraphModule,
    IndexingModule,
    LlmModule,
    RetrievalModule,
    WebhookModule
  ],
  controllers: [AppController],
  providers: [AppService]
})
export class AppModule { }
