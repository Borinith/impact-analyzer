import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DB } from '../database/database.module.js';
import * as schema from '../database/schema.js';
import { edges as edgesT, indexRuns, nodes as nodesT } from '../database/schema.js';
import { EdgeDraft, NodeDraft } from './drafts.js';

@Injectable()
export class GraphStore {
  constructor(@Inject(DB) private readonly db: PostgresJsDatabase<typeof schema>) { }

  async save(repo: string, commitSha: string, nodeDrafts: NodeDraft[], edgeDrafts: EdgeDraft[]) {
    return this.db.transaction(async (tx) => {
      const [run] = await tx.insert(indexRuns)
        .values({ repo, commitSha, status: 'running' })
        .onConflictDoUpdate({
          target: [indexRuns.repo, indexRuns.commitSha],
          set: { status: 'running', startedAt: new Date(), finishedAt: null },
        })
        .returning({ id: indexRuns.id });

      const saved = nodeDrafts.length
        ? await tx.insert(nodesT)
          .values(nodeDrafts.map((n) => ({ ...n, runId: run.id, line: n.line ?? null })))
          .onConflictDoUpdate({
            target: [nodesT.runId, nodesT.kind, nodesT.key],
            set: {
              name: sql`excluded.name`,
              file: sql`excluded.file`,
              line: sql`excluded.line`,
              meta: sql`excluded.meta`,
            },
          })
          .returning({ id: nodesT.id, kind: nodesT.kind, key: nodesT.key })
        : [];

      const idOf = new Map(saved.map((n) => [`${n.kind}:${n.key}`, n.id]));

      const rows = edgeDrafts.map((e) => {
        const fromNode = idOf.get(`${e.fromKind}:${e.fromKey}`);
        const toNode = idOf.get(`${e.toKind}:${e.toKey}`);

        if (!fromNode || !toNode) {
          throw new Error(`Dangling edge ${e.fromKind}:${e.fromKey} -> ${e.toKind}:${e.toKey}`);
        }

        return {
          runId: run.id,
          fromNode,
          toNode,
          kind: e.kind,
          evidence: e.evidence
        };
      });

      if (rows.length) {
        await tx.insert(edgesT)
          .values(rows)
          .onConflictDoUpdate({
            target: [edgesT.fromNode, edgesT.toNode, edgesT.kind],
            set: { evidence: sql`excluded.evidence` },
          });
      }

      await tx.update(indexRuns)
        .set({ status: 'done', finishedAt: new Date() })
        .where(eq(indexRuns.id, run.id));

      return {
        runId: run.id,
        nodes: saved.length,
        edges: rows.length
      };
    });
  }
}
