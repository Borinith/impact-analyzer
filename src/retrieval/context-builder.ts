import { dedent } from './ts-chunker.js';

export type RetrievedChunk = {
  path: string;
  symbol: string;
  startLine: number;
  endLine: number;
  body: string;
  rank: number;
};

/**
 * Removes the consumer root prefix from a path for display to the model.
 *
 * Every chunk header otherwise repeats an identical prefix, so the distinguishing part of a
 * path is a small fraction of a long string the model must reproduce verbatim. Transcription
 * of long redundant identifiers is a known weak point, and one observed failure inserted a
 * directory segment that does not exist while naming the right file.
 *
 * Paths outside the root are returned unchanged: graph files and other repositories must not
 * be mangled into something that no longer resolves.
 *
 * @param path - Repository-relative path as stored.
 * @param root - Consumer root, e.g. `repo/src/app`; when absent nothing is stripped.
 * @returns The path as the model should see and cite it.
 */
export function stripRoot(path: string, root?: string): string {
  if (!root) {
    return path;
  }
  const prefix = root.endsWith('/') ? root : `${root}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/**
 * Renders a chunk into the exact textual form sent to the model.
 *
 * Every line carries its absolute file line number. Without them the model counts lines from
 * the chunk header, which spends reasoning budget on arithmetic and produces off-by-one
 * citations. Numbering happens only at render time; stored bodies stay unnumbered.
 *
 * @param c - Chunk to serialize; body should already be dedented if budgeting.
 * @param root - Consumer root stripped from the displayed path; citations are expanded back.
 * @returns Header line plus numbered body, exactly as it appears in the prompt.
 */
export function renderChunk(c: RetrievedChunk, root?: string): string {
  const numbered = c.body.split('\n').map((l, i) => `${c.startLine + i}: ${l}`).join('\n');
  return `--- ${stripRoot(c.path, root)} (lines ${c.startLine}-${c.endLine}, ${c.symbol})\n${numbered}`;
}

/**
 * Converts a model context window into a character budget for retrieved code.
 *
 * The window must also hold the system prompt, the contract facts and the model's
 * own answer, so those are subtracted before converting. `charsPerToken` is a
 * deliberately conservative planning estimate, not a measurement: it varies by
 * tokenizer and by content mix, and the provider's own token counts are checked
 * after the call to catch a wrong guess.
 *
 * @param opts.contextTokens - Total window configured for the model.
 * @param opts.outputReserve - Tokens reserved for the verdict JSON.
 * @param opts.promptOverheadTokens - Tokens for system prompt, stack hints and facts.
 * @param opts.charsPerToken - Conservative characters-per-token estimate.
 * @returns Characters available for rendered chunks; never negative.
 * @throws Error if the reserves leave no room, which is a configuration error.
 */
export function budgetChars(opts: {
  contextTokens: number;
  outputReserve: number;
  promptOverheadTokens: number;
  charsPerToken: number;
}): number {
  const usable = opts.contextTokens - opts.outputReserve - opts.promptOverheadTokens;
  if (usable <= 0) {
    throw new Error('LLM reserves leave no room for code context');
  }

  return Math.floor(usable * opts.charsPerToken);
}

/**
 * Tests whether a source line references a term as a whole token.
 *
 * Mirrors the full-text index: `to_tsquery` compares whole lexemes, so
 * `MedicineTypes` does not match `MedicineType`. Substring matching diverged from
 * retrieval and kept a parent chunk alive on a plural form no child had been
 * retrieved for, which then overflowed the budget and forced a false `uncertain`.
 *
 * @param line - Source line text.
 * @param term - Sanitized term from parseTerms; word characters only, no escaping needed.
 * @returns True when the line contains the term as a whole token, case-insensitively.
 */
export function matchesTerm(line: string, term: string): boolean {
  return new RegExp(`\\b${term}\\b`, 'i').test(line);
}

/**
 * Splits a raw query string into sanitized full-text search terms.
 *
 * Splits on whitespace and commas, then strips every non-word character so
 * that identifiers containing punctuation cannot break `to_tsquery` syntax.
 *
 * @param q - Raw query, e.g. `"comment"` or `"shortName, expirationDate"`.
 * @returns Usable terms in input order; empty array if nothing survives sanitizing.
 */
export function parseTerms(q: string): string[] {
  return q.split(/[\s,]+/).map((t) => t.replace(/[^\w]/g, '')).filter(Boolean);
}

/**
 * Finds the absolute file line numbers where any search term occurs.
 *
 * Matching is case-insensitive substring: deliberately conservative, because
 * over-reporting keeps a parent chunk alive, while under-reporting would drop
 * evidence. Comment lines may be reported; that is acceptable for both uses.
 *
 * Used for two things: safe parent deduplication, and precise citations
 * (line 231 rather than "method spanning 168-239").
 *
 * @param c - Retrieved chunk; `startLine` anchors body line 0 to the file.
 * @param terms - Sanitized terms from {@link parseTerms}.
 * @returns 1-based file line numbers in ascending order; empty if none match.
 */
export function hitLines(c: RetrievedChunk, terms: string[]): number[] {
  return c.body.split('\n')
    .map((l, i) => (terms.some((t) => matchesTerm(l, t)) ? c.startLine + i : 0))
    .filter(Boolean);
}

/**
 * Drops class-level chunks whose evidence is already carried by their methods.
 *
 * A chunk is dropped only when it strictly contains another chunk from the same
 * file AND contributes no hit line of its own. The second condition matters:
 * class-level fields are not chunked separately, so a parent may be the only
 * carrier of a reference.
 *
 * Order-independent - does not rely on rank, so a parent ranking above its own
 * method is still dropped.
 *
 * @param chunks - Retrieved chunks, any order.
 * @param terms - Sanitized terms used to compute hit lines.
 * @returns Chunks that carry unique evidence, in input order.
 */
export function dropRedundantParents(chunks: RetrievedChunk[], terms: string[]): RetrievedChunk[] {
  const hits = new Map(chunks.map((c) => [c, hitLines(c, terms)]));

  return chunks.filter((c) => {
    const children = chunks.filter((o) => o !== c && o.path === c.path
      && o.startLine >= c.startLine && o.endLine <= c.endLine
      && (o.startLine > c.startLine || o.endLine < c.endLine));

    if (!children.length) {
      return true;
    }

    const covered = new Set(children.flatMap((o) => hits.get(o)!));

    return hits.get(c)!.some((l) => !covered.has(l));
  });
}

/**
 * Packs retrieved chunks into a character budget, applying {@link dedent}.
 *
 * Cost is measured on the **rendered** chunk, header included, plus the separator
 * that joins it to the previous one. Budgeting bodies alone under-counted a real
 * payload by roughly 1200 characters, which is enough to overflow a small window.
 *
 * Oversized chunks are skipped rather than stopping the pass, so one large class
 * cannot block smaller relevant chunks. `dropped` must reach the caller: a
 * truncated context forbids a `safe` verdict.
 *
 * @param chunks - Chunks in rank order, already deduplicated.
 * @param maxChars - Budget in characters, typically from {@link budgetChars}.
 * @param root - Consumer root stripped from the displayed path; citations are expanded back.
 * @returns Kept chunks with dedented bodies, rendered character total, and dropped chunks.
 */
export function assembleContext(chunks: RetrievedChunk[], maxChars: number, root?: string) {
  const kept: RetrievedChunk[] = [];
  const dropped: RetrievedChunk[] = [];
  let chars = 0;

  for (const c of chunks) {
    const candidate = { ...c, body: dedent(c.body) };
    const cost = renderChunk(candidate, root).length + (kept.length ? 2 : 0);

    if (chars + cost > maxChars) {
      dropped.push(c);
      continue;
    }

    kept.push(candidate);
    chars += cost;
  }

  return { chunks: kept, chars, dropped };
}
