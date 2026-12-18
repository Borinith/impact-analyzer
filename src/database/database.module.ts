import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.js';

export const DB = Symbol('DB');
export const SQL = Symbol('SQL');

@Global()
@Module({
  providers: [
    {
      provide: SQL,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        postgres(config.getOrThrow<string>('DATABASE_URL'), {
          password: config.getOrThrow<string>('POSTGRES_PASSWORD')
        })
    },
    {
      provide: DB,
      inject: [SQL],
      useFactory: (client: postgres.Sql) => drizzle(client, { schema }),
    }
  ],
  exports: [SQL, DB]
})
export class DatabaseModule { }
