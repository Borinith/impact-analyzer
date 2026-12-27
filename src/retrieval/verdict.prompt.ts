import { ContractChange } from "../graph/contract-change.js";
import { renderChunk, RetrievedChunk } from "./context-builder.js";
import { StackHints } from "./stack-hints.js";
import { VerdictStatus } from "./verdict.schema.js";

/**
 * Builds the verdict prompt from a contract change and retrieved consumer code.
 *
 * The change and the standing producer behavior are rendered as separate, labelled
 * sections. Merging them let the model read a long-standing rejection rule as newly
 * introduced, which produced a mass false positive on unchanged properties.
 *
 * Affected identifiers are listed explicitly rather than left for the model to infer
 * from prose: one run dropped an identifier from its JSON while discussing it in text.
 *
 * @param change - Schema name, affected identifiers, new-change facts and standing behavior.
 * @param chunks - Retrieved consumer code, already deduplicated, dedented and budgeted.
 * @param hints - Optional stack semantics detected from the repository.
 * @param root - Consumer root stripped from the displayed path; citations are expanded back.
 * @returns System instruction and user evidence message.
 */
export function buildPrompt(
  change: ContractChange,
  chunks: RetrievedChunk[],
  hints?: StackHints,
  root?: string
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
- The same discipline applies to safe. A safe conclusion that depends on producer behavior the facts do not state is not a safe conclusion: use uncertain and record the dependency. Optionality and requiredness stated in the facts ARE stated behavior; do not hedge on them.
- Apply a standing rule only to the condition it names. A rule about rejecting an unmatched columnName says nothing about extra body properties; a rule about required properties says nothing about unknown ones. Never widen a rule to a case it does not name.
- Before emitting, review every claim. If its conclusion (breaking OR safe) depends on producer behavior the facts do not state, DELETE the claim and move the dependency to missingEvidence. Recording the dependency is not sufficient; the claim must be removed.
- Forwarding an object proves transmission, not rejection. A spread or a service call shows where data goes; it is never by itself evidence that the producer refuses it.
- A generic utility that merely mentions the identifier is not evidence about the changed schema. A cited line must link that code to the schema or to its data path.
- A property that became required still exists. Do not claim its columnName is undefined.
- Standing behavior is not a regression. A break must follow from what is NEW in this diff. If a clause would have failed before the change too, it is not caused by it.
- For a REMOVED property, decide by HOW the consumer uses it:
  (a) as a filter/order columnName that a CITED LINE SHOWS BEING SENT to the producer -> breaking. A client-side rendering key (column definition, displayed-column list, CSS class) is not a producer-validated name unless a cited line shows it transmitted.
  (b) reading it from a response -> the value is now absent; breaking if the consumer renders or computes on it without handling absence;
  (c) only sending it as an extra request-body property -> NOT a break by itself. Whether unknown properties are rejected is producer behavior: report it in missingEvidence unless the facts state it.
- For an ADDED property:
  (d) the consumer forwards whole objects unchanged, so new optional fields pass through -> safe;
  (e) the consumer's model lacks a NEW OPTIONAL field -> not a regression; report it as "feature not adopted", status safe.
- For an enum member:
  (f) a new member is additive -> safe, PROVIDED existing members keep their values. If value stability is not stated in the facts, put it in missingEvidence; do not assume it.
  (g) a removed member the consumer READS from a response -> breaking: the value never arrives.
  (h) a removed member the consumer only SENDS -> not a break by itself. Whether undefined numeric values are rejected is producer behavior: report it in missingEvidence unless the facts state it.
- For a REQUIREDNESS change on a property that STILL EXISTS:
  (i) became required: the name still resolves. The break, if any, is in the VALUES the consumer sends. Check whether it sends null or omits the property, and apply the stated requiredness behavior. Do not route this through the REMOVED branch.
  (j) became optional: a relaxation. Previously valid requests stay valid -> safe, unless the consumer relied on the producer rejecting absence.
- If the provided code does not determine the answer, use status "uncertain" and list what is missing in missingEvidence. Do not guess.
${stack}
Output JSON only:
{"status":"${statuses}","claims":[{"text":"...","citations":[{"path":"...","line":1}]}],"missingEvidence":[]}`;

  const code = chunks.map((c) => renderChunk(c, root)).join('\n\n');

  const standing = change.standing.length
    ? change.standing.map((s) => `- ${s}`).join('\n')
    : '(none specified — assume no producer behavior beyond the change above)';

  const user = `Contract change (what is NEW in this diff):
${change.facts}

Affected identifiers that must each be adjudicated:
${change.affected.join(', ')}

Standing producer behavior (UNCHANGED by this diff, true before and after):
${standing}

Consumer code retrieved for the affected identifiers:
${code}`;

  return { system, user };
}
