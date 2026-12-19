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
  private cache: Record<string, { statements: string[] }> | null = null;

  /**
   * Returns the statements authored for a repository.
   *
   * @param repo - Producer repository in `owner/name` form, as stored on the index run.
   * @returns Statements in authored order; empty when the file or the entry is absent.
   */
  forRepo(repo: string): string[] {
    if (this.cache === null) {
      try {
        this.cache = JSON.parse(readFileSync(join(process.cwd(), 'producer-semantics.json'), 'utf8'));
      } catch {
        this.log.warn('producer-semantics.json not found or unreadable; verdicts will hedge on producer behavior');
        this.cache = {};
      }
    }
    return this.cache![repo]?.statements ?? [];
  }
}
