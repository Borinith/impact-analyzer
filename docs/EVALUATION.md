# Evaluation

Back to [README](../README.md).

Everything here was measured on one repository with one local 9B model. It establishes that the mechanism works; it does not measure quality at scale. This file is the single home for measurement tables — other documents link here rather than repeat the numbers.

## Retrieval (deterministic)

Two identifiers from the consumer corpus, labelled by grep; prose comments excluded. Identifier names are anonymized here.

| query | chunks after dedup | precision | recall |
|---|---|---|---|
| field A | 9 | 1.000 | 1.000 |
| field B | 12 | 1.000 | 1.000 |

`recall@10` was 0.762 for field B: ten chunks did not cover every consumer line. That is why the context budget is measured in characters rather than a fixed top-k — a fixed k truncates silently, without recording what was lost, and the verdict would rest on invisible evidence.

## Verdicts

Local 9B model, reasoning budget 4096.

| contract change | expected | result |
|---|---|---|
| property removed | breaking | breaking |
| three properties at once | breaking | breaking |
| optional property added | safe | safe |
| required property added | breaking | breaking |
| property renamed | breaking | breaking |
| property became required | breaking | breaking |
| property became optional | safe | safe |
| enum member added | safe | safe |

Latency ~3 minutes per verdict at ~25 tok/s.

Five of the eight still hit the server's forced wrap-up at 4096; three finished naturally. Label agreement is not soundness: `required property added` reached `breaking` only after producer semantics stated which types are reference types — before that it produced a false `safe`. Three cases carry documented reasoning defects; see [Limitations](#limitations).

The eight cases were re-measured after paths became root-relative in the prompt; no verdict flipped.

### Mirror pairs

Two pairs rest on identical retrieved evidence and must yield opposite verdicts:

- **optional added** (safe) vs **required added** (breaking) — both cite a field absent from the consumer's interface.
- **became optional** (safe) vs **became required** (breaking) — both cite `string | null` and the same normalization line; retrieved context is byte-identical at 24 152 characters.

The verdict is driven by the direction of the change, not by the identifier or the shape of the evidence. A constant `breaking` scores 62.5%, a constant `safe` 37.5%.

## Reasoning cost tracks open questions and required checks

Two kinds of intervention moved deliberation in opposite directions:

| intervention | case | reasoning chars | change |
|---|---|---|---|
| supplied the missing rejection rule | three properties, budget 4096 | 17 969 → 12 172 | −32% |
| supplied the missing enum semantics | enum member added, budget 1024 | 4 640 → 3 246 | −30% |
| expanded the rule set (a)-(h) plus the safe-symmetry rule | enum member added, budget 1024 | 3 246 → 4 025 | +24% |

Closing an open question removes deliberation. Once value stability was stated, the model checked it and stopped: "value stability IS stated. Good, no missingEvidence needed." Adding a rule adds a check to perform, and checks cost deliberation.

The third row changed rules and standing statements together, so the +24% cannot be attributed to rules alone. Three data points, one repository — an interpretation, not a law.

A later observation cuts against a simple reading: shortening paths reduced context by ~600 characters and *lengthened* deliberation on two cases, while improving one verdict. Context volume is not a monotonic predictor of reasoning depth.

## Limitations

- **Citation precision is undefined for absence claims.** A claim proving an identifier is unused cannot cite a line containing it. Observed 0.000 on the enum case with five legitimate citations: the member appears nowhere in the corpus, so an on-target citation is impossible by construction. Across cases the value ranged 0.000-1.000; the low ones were correct behavior, not errors.
- **Precision measures token presence, nothing more.** It does not check that the file relates to the changed schema — a pluralization pipe from another feature area passed at 1.000. Nor that the claim obeys the prompt's rules: on the rename case five claims scored 1.000 while three asserted breaks the rules forbid — an empty rendered cell, and an extra request-body property whose rejection is not stated. The verdict stayed correct through the filter claim.
- **The output does not always carry what the reasoning established.** Three instances: prose named "lines 124-125, 139-140" while citing only 124 and 139; on `required property added` the reasoning separated existing items (which carry the new field forward and are safe) from newly created ones (which omit it and break), then emitted a single claim about *update* requests with empty `missingEvidence`; on the removal case a claim stating a path "cannot be asserted as breaking or safe" sat under a `breaking` heading. Verdicts were correct; the qualifications were not transmitted.
- **Parent deduplication removes call sites.** The model detects this and reports it in `missingEvidence`. A known loss, not a silent one.
- **An identifier absent from the corpus under-evidences its own case.** For a newly added required property, retrieval falls back to schema-name matches and misses the create path where the break occurs.
- **Verdicts move non-monotonically with reasoning effort.** More budget flipped `required property added` from `breaking` to a false `safe`; larger context cut claim count from 3 to 1; four extra prompt tokens at identical evidence cut deliberation 27% and flipped `safe` to `uncertain`. Under-budgeting forces false `uncertain`, and removing the cap produced no answer at all — reasoning scaled linearly with the budget (17.9k → 36.0k characters). Shortening paths cut context ~600 characters and lengthened deliberation on two cases. Budget is a knob to tune per model, not a quality guarantee. Per-schema decomposition is implemented; per-identifier is not.
- **Queue behavior is only partly covered by tests.** Registration, enqueue, progressive republication and resume-after-kill were each observed on a live pull request. Supersession and comment deduplication have unit tests with mocked clients. Concurrency limits, retry, and a second consecutive crash were never exercised; the processors themselves have no tests.
- **Producer semantics must be authored.** They are not derivable from a diff. Without them the model correctly hedges. A wrong statement changes the expected verdict, so it must be verified against the producer.
- **The case set was authored by me.** Eight cases, no held-out set, one repository, one stack (Angular). Producer and consumer live in the same repository, so cross-repository retrieval is supported by configuration but unmeasured. This validates the mechanism; it does not measure quality.
