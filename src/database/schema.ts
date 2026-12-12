import { bigint, bigserial, customType, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

const tsvector = customType<{ data: string }>({
  dataType() {
    return 'tsvector';
  }
});

export const indexRuns = pgTable('index_runs', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  repo: text('repo').notNull(),
  commitSha: text('commit_sha').notNull(),
  status: text('status').notNull().default('pending'),
  startedAt: timestamp('started_at', { withTimezone: true }).defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true })
}, (t) => [uniqueIndex('index_runs_repo_commit_sha_uq').on(t.repo, t.commitSha)]);

export const nodes = pgTable('nodes', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  runId: bigint('run_id', { mode: 'number' }).notNull()
    .references(() => indexRuns.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  key: text('key').notNull(),
  name: text('name').notNull(),
  file: text('file'),
  line: integer('line'),
  meta: jsonb('meta').notNull().default({})
}, (t) => [uniqueIndex('nodes_run_kind_key_uq').on(t.runId, t.kind, t.key)]);

// Direction: edge A -> B means "A depends on B"
//
// The main request of the project is a reverse path: "who is affected by the change to node X".
// The modified node is in the to_node position, so we follow the incoming edges:
//
//   with recursive affected as (
//     select id from nodes where run_id = $1 and key = any($2)
//     union
//     select e.from_node from affected a
//       join edges e on e.to_node = a.id and e.run_id = $1
//   )
//
// edges_run_to_idx handles the join inside the recursion (at each depth level).
// Implementation: GraphService.findAffected()
export const edges = pgTable('edges', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  runId: bigint('run_id', { mode: 'number' }).notNull()
    .references(() => indexRuns.id, { onDelete: 'cascade' }),
  fromNode: bigint('from_node', { mode: 'number' }).notNull()
    .references(() => nodes.id, { onDelete: 'cascade' }),
  toNode: bigint('to_node', { mode: 'number' }).notNull()
    .references(() => nodes.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  evidence: jsonb('evidence').notNull()
}, (t) => [
  uniqueIndex('edges_from_to_kind_uq').on(t.fromNode, t.toNode, t.kind),
  index('edges_run_to_idx').on(t.runId, t.toNode),
  index('edges_run_from_idx').on(t.runId, t.fromNode)
]);

export const clientChunks = pgTable('client_chunks', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  runId: bigint('run_id', { mode: 'number' }).notNull()
    .references(() => indexRuns.id, { onDelete: 'cascade' }),
  path: text('path').notNull(),
  symbol: text('symbol').notNull(),
  startLine: integer('start_line').notNull(),
  endLine: integer('end_line').notNull(),
  body: text('body').notNull(),
  bodyTsv: tsvector('body_tsv').notNull()
}, (t) => [
  uniqueIndex('client_chunks_run_path_symbol_line_uq').on(t.runId, t.path, t.symbol, t.startLine),
  index('client_chunks_tsv_idx').using('gin', t.bodyTsv),
  index('client_chunks_run_idx').on(t.runId)
]);
