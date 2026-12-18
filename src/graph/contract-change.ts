import { PropChange, SchemaDiff } from './graph.service.js';

/**
 * One adjudicable unit: a schema, the identifiers it changed, and the facts to send.
 */
export type ContractChange = {
  schema: string;
  affected: string[];
  facts: string;
  standing: string[];
};

/**
 * Mapper output, including schemas deliberately not sent to the model.
 */
export type ContractChangeSet = {
  changes: ContractChange[];
  skipped: { schema: string; reason: string }[];
};

/**
 * Renders an OpenAPI type together with its format.
 *
 * Format is not optional detail: `int32` → `int64` keeps the type `integer`, so a
 * rendering without formats would state "integer to integer" and hide the change.
 *
 * @param type - OpenAPI type, or null when absent.
 * @param format - OpenAPI format, or null when absent.
 * @returns `type(format)` when a format exists, otherwise the type, or `unknown`.
 */
function renderType(type: string | null, format: string | null): string {
  const t = type ?? 'unknown';
  return format ? `${t}(${format})` : t;
}

/**
 * Renders one property type change as a facts sentence.
 *
 * @param c - Property change carrying both types and both formats.
 * @returns Sentence naming the property and both sides of the change.
 */
function renderPropChange(c: PropChange): string {
  return `property '${c.name}' changed type from ${renderType(c.before, c.formatBefore)} to ${renderType(c.after, c.formatAfter)}`;
}

/**
 * Projects schema diffs into adjudicable units with generated facts.
 *
 * One unit per schema, so a change touching several schemas becomes several bounded
 * model calls rather than one oversized context: context volume was measured to dilute
 * reasoning depth at a fixed reasoning budget.
 *
 * Three requiredness distinctions are preserved because they yield opposite verdicts on
 * identical consumer evidence: a new optional property, a new required property, and an
 * existing property becoming required. The last appears only in `requiredAdded` and
 * never in `added`, so the two sets are treated as independent rather than nested.
 *
 * Property changes are rendered with their formats. `int32` → `int64` keeps the OpenAPI
 * type `integer`, so a type-only rendering would state "integer to integer" and hide the
 * change from the model.
 *
 * Schema keys are used verbatim as retrieval anchors. Verified on this producer: all keys
 * are bare type names. Reducing a qualified key to its last segment was removed because
 * OpenAPI permits dots inside a name, so `Medicine.Dto` would lose `Medicine`. If another
 * producer uses qualified keys, the reduction must be chosen from its actual keys.
 *
 * Schema-level additions are skipped: no consumer references a schema that did not exist.
 * Schema-level removals collapse to a single statement, otherwise every field of a deleted
 * DTO would demand its own claim.
 *
 * Producer semantics are returned separately in `standing`, never merged into `facts`.
 * Merging them let the model read a long-standing rejection rule as newly introduced and
 * declare six unchanged properties broken. They are not derivable from the diff, and
 * without them the model correctly hedges instead of concluding.
 *
 * @param diffs - Schema diffs between two index runs.
 * @param semantics - Standing producer behavior statements for this repository; may be
 * empty, in which case the prompt states that no behavior beyond the change is known.
 * @returns Adjudicable units carrying the schema anchor, sorted affected identifiers,
 * change-only facts and standing behavior, plus skipped schemas with reasons.
 * Ordering is deterministic so prompts are reproducible across runs.
 */
export function toContractChanges(diffs: SchemaDiff[], semantics: string[]): ContractChangeSet {
  const changes: ContractChange[] = [];
  const skipped: { schema: string; reason: string }[] = [];

  for (const d of diffs) {
    const schema = d.key;

    if (d.change === 'added') {
      skipped.push({ schema, reason: 'Schema added: no consumer references it yet' });
      continue;
    }

    const statements: string[] = [];
    const affected = new Set<string>();

    if (d.change === 'removed') {
      statements.push(`Schema ${schema} removed.`);
      affected.add(schema);
    } else {
      if (d.typeChange) {
        statements.push(`Schema ${schema} changed type from ${renderType(d.typeChange.before, null)} to ${renderType(d.typeChange.after, null)}.`);
        affected.add(schema);
      }

      const added = new Set(d.added);
      const removed = new Set(d.removed);
      const reqAdded = new Set(d.requiredAdded);

      for (const p of d.removed) {
        statements.push(`Schema ${schema}: property '${p}' removed.`);
        affected.add(p);
      }

      for (const p of d.added) {
        statements.push(reqAdded.has(p)
          ? `Schema ${schema}: required property '${p}' added.`
          : `Schema ${schema}: optional property '${p}' added.`);
        affected.add(p);
      }

      for (const p of d.requiredAdded) {
        if (added.has(p)) {
          continue;
        }

        statements.push(`Schema ${schema}: property '${p}' became required (was optional).`);
        affected.add(p);
      }

      for (const p of d.requiredRemoved) {
        if (removed.has(p)) {
          continue;
        }

        statements.push(`Schema ${schema}: property '${p}' became optional (was required).`);
        affected.add(p);
      }

      for (const c of d.changed) {
        statements.push(`Schema ${schema}: ${renderPropChange(c)}.`);
        affected.add(c.name);
      }

      for (const m of d.membersRemoved) {
        statements.push(`Schema ${schema}: enum member '${m}' removed.`);
        affected.add(m);
      }

      for (const m of d.membersAdded) {
        statements.push(`Schema ${schema}: enum member '${m}' added.`);
        affected.add(m);
      }
    }

    if (!affected.size) {
      skipped.push({ schema, reason: 'No adjudicable change' });
      continue;
    }

    changes.push({
      schema,
      affected: [...affected].sort(),
      facts: statements.join(' '),
      standing: semantics
    });
  }

  return { changes, skipped } as ContractChangeSet;
}
