import { Injectable, Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Supplies standing producer behavior statements per repository.
 *
 * These statements are not derivable from a schema diff: the graph knows what changed,
 * not how the producer validates requests. Without them the model correctly hedges, so
 * they are authored once per producer rather than repeated in every request.
 *
 * A missing file or repository yields an empty list, which the prompt renders as an
 * explicit statement that no behavior beyond the change is known. Degrading visibly
 * beats inventing rules.
 */
@Injectable()
export class ProducerSemantics {
  private readonly log = new Logger(ProducerSemantics.name);
  private readonly warnedRepos = new Set<string>();
  private cache: Record<string, { statements: string[] }> | null = null;
  private warnedMissingFile = false;

  /**
 * Returns the standing behavior statements authored for a repository.
 *
 * Only a successful read is cached: caching a failure would hide an operator's fix until
 * restart, turning a recoverable misconfiguration into a sticky one.
 *
 * A missing entry is reported as loudly as a missing file. Both leave the model without
 * producer semantics, and silence would let hedged verdicts pass for measured ones.
 *
 * @param repo - Producer repository in `owner/name` form, as stored on the index run.
 * @returns Statements in authored order; empty when the file or the entry is absent.
 */
  forRepo(repo: string): string[] {
    if (this.cache === null) {
      try {
        this.cache = JSON.parse(readFileSync(join(process.cwd(), 'producer-semantics.json'), 'utf8'));
      } catch {
        if (!this.warnedMissingFile) {
          this.log.warn('producer-semantics.json not found or unreadable; verdicts will hedge on producer behavior');
          this.warnedMissingFile = true;
        }

        return [];
      }
    }

    const entry = this.cache![repo];
    if (!entry) {
      if (!this.warnedRepos.has(repo)) {
        this.log.warn(`no producer-semantics entry for ${repo}; verdicts will hedge on producer behavior`);
        this.warnedRepos.add(repo);
      }

      return [];
    }

    return entry.statements ?? [];
  }
}
