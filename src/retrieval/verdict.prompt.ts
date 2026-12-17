import { assembleContext, renderChunk, RetrievedChunk } from "./context-builder.js";
import { StackHints } from "./stack-hints.js";
import { VerdictStatus } from "./verdict.schema.js";

/**
 * Builds the verdict prompt from deterministic contract facts and retrieved code.
 *
 * The rules are language-agnostic: they speak about producers and consumers, not
 * about a framework. Stack-specific semantics arrive via `hints`, so supporting a
 * new stack does not require editing the rules.
 *
 * The three-way distinction is spelled out because a naive reading marks
 * "consumer not updated" as breaking, while an unused optional field breaks nothing.
 * 
 * Bodies arrive already dedented from {@link assembleContext}; this function only
 * renders them. Dedenting in both places would duplicate the transformation and
 * let the budgeted form drift from the sent form.
 *
 * @param facts - Contract diff produced by static analysis; treated as ground truth.
 * @param chunks - Retrieved consumer code, already deduplicated and dedented.
 * @param hints - Optional stack semantics, e.g. runtime behavior of type declarations.
 * @returns System instruction and user evidence message, ready for a completion call.
 */
export function buildPrompt(
  facts: string,
  chunks: RetrievedChunk[],
  hints?: StackHints
): { system: string; user: string } {
  const statuses = Object.values(VerdictStatus).join('|');
  const stack = hints
    ? `\nConsumer stack: ${hints.label}\nSemantics to account for:\n${hints.notes.map((n) => `- ${n}`).join('\n')}\n`
    : '';

  const system = `
You assess whether a contract change breaks its consumers.

Rules:
- Cite ONLY path and line numbers present in the provided code. Never invent a location.
- Every claim needs at least one citation.
- Each code line is prefixed with its absolute file line number. Copy that number into citations; never count lines yourself.
- Cite the line that contains the identifier, not the enclosing signature.
- Adjudicate EVERY affected identifier separately: breaking, safe, or "feature not adopted", each with a citation. Absence of a new optional field from the consumer's model is itself evidence for "not adopted" - cite the model declaration.
- Assert producer behavior only when the facts state it. If a conclusion depends on producer behavior the facts do not state, record that dependency in missingEvidence instead of asserting it as a break.
- Distinguish three cases:
  (a) the consumer sends an identifier the producer no longer defines -> breaking;
  (b) the consumer forwards whole objects unchanged, so new optional fields pass through -> safe;
  (c) the consumer's model lacks a NEW OPTIONAL field -> not a regression; report it as "feature not adopted", status safe.
- If the provided code does not determine the answer, use status "uncertain" and list
  what is missing in missingEvidence. Do not guess.
${stack}
Output JSON only:
{"status":"${statuses}","claims":[{"text":"...","citations":[{"path":"...","line":1}]}],"missingEvidence":[]}`;

  const code = chunks.map(renderChunk).join('\n\n');

  const user = `Contract change (determined by static analysis, trust it):
${facts}

Consumer code retrieved for the affected identifiers:
${code}`;

  return { system, user };
}
