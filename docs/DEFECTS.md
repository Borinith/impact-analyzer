# Defects found by measurement

Back to [README](../README.md).

Each was found by a metric or a failing case, not by inspection. Eleven of the eighteen were in my own code; seven were model behavior the guards caught.

## Retrieval and indexing

- Dot-qualified access (`item.comment`) was invisible to the search index.
- HTML comments were indexed as code, producing false positives.
- HTML templates were not indexed at all — 8 consumer lines unreachable.
- Redundant parent chunks overflowed the budget and forced false `uncertain`.
- Substring term matching diverged from the index's whole-lexeme matching, keeping a parent chunk alive on a plural form and forcing false `uncertain`.
- Retrieval anchors were fed into the coverage check, demanding claims about the schema itself.

## Presentation and bookkeeping

- Without line numbers the model counted lines itself and produced off-by-one citations. Numbering raised citation precision from 0.000 to 1.000.
- Greedy JSON extraction broke on braces in prose and discarded a correct `safe`.
- `missingEvidence` objects were silently dropped by a string-only filter.
- Change facts and standing producer behavior were merged into one block. The model read a long-standing rejection rule as newly introduced and declared six unchanged properties broken. Separating the sections and stating case-insensitive matching removed it.
- Progressive publication headlined `safe` while a schema was still pending — a confident verdict about a change not yet examined. A pending schema now blocks `safe` but not `breaking`.

## Model behavior caught by guards

- An unsupported assumption supported a `safe` verdict: the model asserted that existing enum values were retained, which the facts never stated — and which matters, because inserting a member can shift implicit values. A rule for enum members plus an explicit semantics statement turned it into a cited assumption.
- A client-side rendering key was treated as a producer-validated name. `matColumnDef` and displayed-column lists never reach the producer, yet a claim asserted it rejects them. Rule (a) now requires a cited line showing transmission.
- A generic utility from an unrelated feature area was cited as evidence about the changed schema, and the validator passed it: the lines did contain the identifier.
- A type was misclassified to reach a permissive rule: `string` was labelled a value type so that "omitting a non-nullable value-type property is accepted" applied, producing a false `safe`. The same series classified `string` correctly elsewhere. Stating type kinds in producer semantics removed the freedom to choose.
- A mistranscribed directory made a correct `safe` unreachable: the claim's only citation was rejected, so nothing survived validation. Resolution by unique file name restored it, and the repair is recorded rather than silent.
- Under a name collision the model cited a different real file that was absent from the evidence. Root-relative paths plus recorded resolution turned the case `safe`; the wrong-file citation itself stays rejected.
- The model cited the prompt's own section label as a location: `{"path": "Schema Medicine", "line": 0}`. Rejected; the claim survived on its valid citations.
