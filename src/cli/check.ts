import { NestFactory } from '@nestjs/core';
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { AppModule } from '../app.module.js';
import { toContractChanges } from '../graph/contract-change.js';
import { GraphService } from "../graph/graph.service.js";
import { ClientCorpusService } from '../retrieval/client-corpus.service.js';
import { ProducerSemantics } from "../retrieval/producer-semantics.js";
import { ChangeResult, overallStatus } from '../retrieval/verdict.aggregate.js';
import { renderCheckReport } from '../retrieval/verdict.renderer.js';
import { VerdictStatus } from '../retrieval/verdict.schema.js';
import { VerdictService } from '../retrieval/verdict.service.js';

/**
 * Runs a full contract check between two indexed snapshots and emits a PR-ready comment.
 *
 * Orchestrates diff, mapping, per-schema adjudication and rendering, so the caller does
 * not author affected lists, anchors or facts by hand.
 *
 * With --dry-run only the deterministic half runs: the diff is mapped and printed as JSON
 * without touching GitHub or the model. That separates a mapping defect from a judgement
 * defect, which a single combined run cannot distinguish.
 *
 * Verdicts are requested sequentially: a local model serves one request at a time, and
 * parallel calls would contend for the same context window and memory.
 *
 * Exit codes: 0 safe, 1 breaking, 2 uncertain, 3 operational failure. A dry run is always 0.
 *
 * @returns Resolves after the application context is closed; sets process.exitCode.
 */
async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      base: { type: 'string' },
      head: { type: 'string' },
      out: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
  });

  const base = Number(values.base);
  const head = Number(values.head);

  if (!Number.isInteger(base) || !Number.isInteger(head)) {
    throw new Error('Usage: npm run check -- --base <runId> --head <runId> [--out <file>] [--dry-run]');
  }

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['warn', 'error'] });

  try {
    const graph = app.get(GraphService);
    const semantics = app.get(ProducerSemantics);

    const info = await graph.runInfo([base, head]);
    const a = info.get(base);
    const b = info.get(head);

    if (!a || !b) {
      throw new Error(`Run not found: ${!a ? base : head}`);
    }

    if (a.repo !== b.repo) {
      throw new Error(`Runs belong to different repositories: ${a.repo} vs ${b.repo}`);
    }

    const diffs = await graph.diffSchemas(base, head);
    const mapped = toContractChanges(diffs, semantics.forRepo(b.repo));

    if (values['dry-run']) {
      process.stdout.write(JSON.stringify(mapped, null, 2) + '\n');
      return;
    }

    const corpus = app.get(ClientCorpusService);
    const verdicts = app.get(VerdictService);

    if (!(await corpus.hasCorpus(head))) {
      await corpus.ingest(head);
    }

    const results: ChangeResult[] = [];

    for (const change of mapped.changes) {
      const report = await verdicts.verdictFor(head, change);
      results.push({ schema: change.schema, affected: change.affected, report });
    }

    const md = renderCheckReport(results, mapped.skipped, { repo: b.repo, commitSha: b.commitSha });

    if (values.out) {
      writeFileSync(values.out, md);
    }
    else {
      process.stdout.write(md + '\n');
    }

    const overall = overallStatus(results.map((r) => r.report.verdict.status));

    process.exitCode = overall === VerdictStatus.Breaking
      ? 1
      : overall === VerdictStatus.Uncertain
        ? 2
        : 0;

  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    process.exitCode = 3;
  } finally {
    await app.close();
  }
}

void main();
