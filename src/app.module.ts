import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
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
    BullModule.forRootAsync({
      inject: [ConfigService],
      /**
       * Builds the shared Redis connection for every queue and worker.
       *
       * maxRetriesPerRequest must be null: BullMQ issues blocking commands, and ioredis
       * would otherwise fail them after its default retry limit and stall the worker.
       *
       * getOrThrow keeps the boot-time contract: a missing REDIS_URL fails immediately with
       * the variable named, not on the first queued pull request.
       *
       * @param config - Application configuration.
       * @returns BullMQ root options carrying the Redis connection.
       */
      useFactory: (config: ConfigService) => ({
        connection: new Redis(config.getOrThrow<string>('REDIS_URL'), {
          maxRetriesPerRequest: null
        }),
      }),
    }),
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
