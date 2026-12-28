# Contract Impact Analyzer

Tells you whether an API contract change breaks its consumers, and links the exact lines — before merge. Every citation is checked against retrieved code; an ungrounded verdict reports `uncertain`, not `safe`.

Designed and built solo: architecture, retrieval, guards, prompt tuning and evaluation.

| Aspect | Status |
|---|---|
| **Implemented** | Contract diff, retrieval, guarded verdicts, PR comment with progressive updates, durable job queue |
| **Measured** | 8 contract-change cases on one repository · deterministic retrieval · unit-tested guards |
| **Not measured** | Cross-repository retrieval · false-positive rate at scale · time saved |
| **Planned** | [Roadmap](#roadmap) |

## In practice

A pull request adds two optional properties to the producer's schemas. Below is the comment the tool posted on that PR: the upper section is the deterministic graph diff, the lower sections are per-schema verdicts, each linking the consumer lines it rests on.

![Contract check posted on a pull request](docs/pr-comment.jpg)

<sub>Permalinks are pinned to the head commit. Each verdict is republished as it completes, so the graph section is never blocked on the model.</sub>

## The problem

A producer removes a field from a response schema. The consumer's TypeScript keeps compiling. The consumer's tests keep passing. Production breaks.

It breaks because the coupling is invisible to the compiler:

```ts
// list.component.ts — a string literal, not a typed reference
out.push({ columnName: 'Comment', valueType: ValueType.String, ... });
```

```html
<!-- list.component.html — a template binding, not TypeScript at all -->
<mat-header-cell mat-sort-header="Comment">
```

```ts
// item.model.ts — an interface, erased at runtime; it strips nothing
interface Item { comment: string | null; }
```

None of these produce a compile error when the producer drops `comment`. The filter clause is rejected at runtime, the column renders empty, and typed values are silently discarded. The failure surfaces in QA or in production, days after the merge that caused it.

Manual detection means grepping every consumer repository for every changed identifier, knowing which hits are real couplings and which are prose. It does not scale, and it is not done consistently.

## What it does

1. **Static analysis** builds a schema graph from the producer's committed OpenAPI document at two commits and diffs it: properties added, removed, retyped; requiredness tightened or relaxed; enum members added or removed; endpoints and their payload types. C# parsing enriches enum members.
2. **Retrieval** indexes consumer code — TypeScript and HTML templates — into semantic chunks (method, class, template element) and finds the chunks referencing affected identifiers.
3. **Judgement**: an LLM receives the diff plus the retrieved code and decides, per identifier, whether the consumer breaks.
4. **Validation**: every citation is checked against the retrieved evidence. Paths are shown to the model relative to the consumer root and restored on citation; a mistranscribed directory is repaired only when the file name is unique in the evidence, and the repair is recorded. Claims with invented locations are rejected. A verdict that cannot be grounded is downgraded to `uncertain`.
5. **Output** is a verdict with `file:line` citations, posted as a pull-request comment.

## Business value

**Mechanism.** Detection moves from production to the producer's pull request, without requiring consumer teams to change anything.

**What it replaces.** Manual cross-repo grep, a QA cycle that discovers the break late, or an incident. The expensive part is not the fix — it is finding out.

**Why false alarms matter more than misses here.** A reviewer who sees one wrong "breaking" stops reading the rest. So `safe` is deliberately harder to emit than `breaking`: it requires at least one claim grounded in consumer code, and every affected identifier must be adjudicated. Adding an optional field is reported as "feature not adopted", not as a break.

**What is not proven.** No measurement of time saved, no false-positive rate at scale. Eight cases on one repository establish that the mechanism works, not that it pays for itself. Treat the ROI as a hypothesis with a plausible mechanism.

## Design principles

- **The LLM never decides what changed.** That is deterministic. The model only answers "does this break the consumer", which genuinely requires judgement, and it must cite lines that exist in the evidence it was given.
- **Evidence or silence.** Truncated context, exhausted output budget, unparseable output, or unadjudicated identifiers all force `uncertain`. A confident verdict built on code the model never saw is the exact failure this tool exists to prevent.
- **Asymmetric error cost.** A missed break is expensive; a false alarm destroys trust. Guards downgrade `safe` aggressively and leave `breaking` intact.
- **Three layers stay separate.** Universal rules live in the prompt, per-producer behavior in configuration, per-change facts in the diff. Merging the last two caused a mass false positive.
- **Measure, do not assume.** Eighteen defects were found by metrics and failing cases rather than by inspection.

## Architecture

<div align="center">

```mermaid
flowchart TD
    GH[GitHub pull_request] --> WH[Webhook · HMAC verify · 202]
    WH --> AQ[(analysis queue · concurrency 3)]
    AQ --> IDX[Index base + head snapshots]
    IDX --> DIF[Diff contracts]
    DIF --> GR[Publish graph comment]
    GR --> DQ[(adjudication queue · concurrency 1)]
    DQ --> COR[Ingest consumer corpus]
    COR --> RET[Retrieve chunks · Postgres FTS]
    RET --> LLM[LLM verdict · one call per schema]
    LLM --> VAL[Validate citations against evidence]
    VAL --> PUB[Republish comment after each verdict]
    VAL -.->|job progress saved| DQ

    class GH,WH,AQ,DQ infra
    class IDX,DIF,GR,COR,RET,VAL,PUB det
    class LLM model

    classDef infra fill:#f1f3f4,stroke:#5f6368,color:#000
    classDef det fill:#e8f0fe,stroke:#4285f4,color:#000
    classDef model fill:#fef7e0,stroke:#f9ab00,color:#000
```

</div>

<sub>Rectangles are steps; cylinders are the two Redis-backed queues, which survive a restart. Grey nodes are boundaries — GitHub and the HTTP ingress. Blue steps are deterministic and tested without a model call; the yellow step is the only model call. The dashed edge is resume-after-crash: completed verdicts are stored as job progress.</sub>

| Component | Choice | Why |
|---|---|---|
| Service | NestJS + TypeScript | DI keeps corpus, verdict and LLM layers separable and testable |
| Storage & search | PostgreSQL + Drizzle | Full-text search with `ts_rank` in the same database; typed migrations; no separate search service to operate |
| TS chunking | tree-sitter | Retrieval units are semantic (method, class), not arbitrary line windows |
| HTML chunking | parse5 | Angular templates are real consumers; a regex would miss nested bindings |
| Retrieval | RAG over Postgres FTS, not embeddings | Deterministic, explainable, no vector infrastructure. Measured precision 1.000 — embeddings would add cost without a demonstrated need |
| Diff → verdict | Pure mapper | `SchemaDiff[]` becomes adjudicable units with generated facts; one bounded model call per schema |
| LLM | Provider-agnostic adapters | OpenAI-compatible (incl. local servers) and Anthropic; switching is configuration |
| Tests | Vitest | Deterministic tests, runnable without a model |
| PR feedback | GitHub webhook + comment service | Signature-verified; the deterministic graph comment posts without waiting for the model |
| Job queue | BullMQ + Redis | Indexing and adjudication outlive a process; an in-process promise is lost on restart with no record work was requested |

Retrieval anchors and affected identifiers are kept apart: the schema name widens retrieval so declarations proving absence reach the context, while only changed identifiers must be adjudicated.

PR feedback is two-phase. The webhook verifies the signature, queues the work and returns `202`; indexing two snapshots and adjudicating each schema take minutes, while GitHub times a webhook out in seconds. The deterministic graph comment is published first, then republished after every verdict, so the reviewer sees impact within the indexing time and results accumulate.

Two queues with different concurrency: analysis at 3 (GitHub and Postgres, I/O-bound), adjudication at 1 (a local model serves one request at a time). One comment per pull request, upserted by marker. Completed verdicts are stored as job progress, so a restart resumes instead of repeating finished model calls — verified by killing the container mid-adjudication and observing the second schema computed while the first was not.

## Results

Eight contract-change cases, local 9B model: **all eight labels matched**. Two pairs rest on byte-identical retrieved evidence and must yield opposite verdicts, so a constant verdict cannot score 8/8. Latency ~3 minutes per verdict.

Label agreement is not soundness. `required property added` reached `breaking` only after producer semantics stated which types are reference types — before that it produced a false `safe`. Several cases carry documented reasoning defects.

Case list, retrieval precision and recall, the reasoning-cost experiments and the full limitations: **[docs/EVALUATION.md](docs/EVALUATION.md)**.

### Guards in action

Four hallucination classes have been observed, all caught without trusting the model:

| citation | why rejected | outcome |
|---|---|---|
| line 231 of the list component attributed to a small models file | line outside every retrieved chunk | claim survived on its second citation |
| `…/medicine/medicine-type/medicine-type.model.ts` | inserted directory segment | **repaired** — the file name is unique in the evidence |
| `…/medicine/medicine.model.ts` for a `MedicineType` change | real file, absent from the evidence | rejected |
| `{"path": "Schema Medicine", "line": 0}` | the prompt's own section label cited as a file | rejected |

The third case is why resolution stays narrow. A name collision between `Medicine` and `MedicineType` led the model to cite a file it was never given; forgiving that would manufacture grounding. The second is a spelling error over code the model did receive, and forgiving it preserved a correct `safe` that had previously become a false `uncertain`.

## Tests

96 tests in 8 files, all passing without a model, a database or a network:

| file | tests | covers |
|---|---|---|
| `contract-change.spec.ts` | 8 | diff → adjudicable units, requiredness distinctions |
| `verdict.aggregate.spec.ts` | 5 | status precedence; an unknown is never reported as safe |
| `verdict.renderer.spec.ts` | 12 | PR comment rendering, permalink pinning, metric placement |
| `verdict.parser.spec.ts` | 17 | JSON extraction, status and claim normalization |
| `context-builder.spec.ts` | 6 | whole-token matching, absolute line numbers |
| `verdict.validator.spec.ts` | 30 | citation validation, coverage, error-cost asymmetry |
| `pr-comment.service.spec.ts` | 10 | upsert by marker, superseded head, duplicate cleanup, human comments untouched |
| `queue.service.spec.ts` | 8 | supersession scoped to one PR, job identity, removal failure tolerance |

The parser and validator were written and tested before the model was connected, so that when the model hallucinated there was already something to catch it. The queue and comment suites use mocked BullMQ and Octokit clients; concurrency limits and crash recovery are verified by observation, not by tests.

## What measurement changed

Eighteen defects were found by metrics and failing cases, not by inspection. Eleven were in my own code; seven were model behavior the guards caught. Three examples of different kinds:

- **A measurement.** Without line numbers the model counted lines itself and produced off-by-one citations. Numbering them raised citation precision from 0.000 to 1.000.
- **An architectural error.** Change facts and standing producer behavior were merged into one prompt block. The model read a long-standing rejection rule as newly introduced and declared six unchanged properties broken. Separating the sections removed it.
- **A bug in my own fix.** Progressive publication headlined `safe` while a schema was still pending — a confident verdict about a change not yet examined. A pending schema now blocks `safe` but not `breaking`.

All eighteen, grouped by layer: **[docs/DEFECTS.md](docs/DEFECTS.md)**.

## Key limitations

- **The case set was authored by me.** Eight cases, no held-out set, one repository, one stack (Angular). Producer and consumer live in the same repository, so cross-repository retrieval is supported by configuration but unmeasured. This validates the mechanism; it does not measure quality.
- **Producer semantics must be authored.** They are not derivable from a diff. Without them the model correctly hedges. A wrong statement changes the expected verdict, so it must be verified against the producer.
- **Verdicts move non-monotonically with reasoning effort.** More budget flipped one case from `breaking` to a false `safe`; four extra prompt tokens at identical evidence cut deliberation and flipped `safe` to `uncertain`. Budget is a knob to tune per model, not a quality guarantee.

Full list: **[docs/EVALUATION.md](docs/EVALUATION.md#limitations)**.

## Quick start

```bash
cp .env.example .env                          # fill in credentials and model settings
cp producer-semantics.example.json producer-semantics.json
docker compose up -d                          # postgres, redis, app
npm test                                      # no model required
```

Then add a webhook in the producer repository pointing at `/webhook/github`.

Setup, configuration reference, running without Docker and replaying a delivery locally: **[docs/SETUP.md](docs/SETUP.md)**.

## Roadmap

- **Per-identifier decomposition**, justified by two measurements but not implemented.
- **Call-site retrieval**, so deduplication stops losing the transmission path.
- **A held-out case set and a second repository**, to test the universality claim.
- **Citing chunks by index instead of path**, removing transcription entirely. Not obviously better: a wrong index is silently valid and points at a real but unintended file, whereas a wrong path is detectable.
- **Classifying transport failures as retryable.** A per-change catch currently turns a model outage into a permanent `uncertain`, so the queue's `attempts: 3` never fires for verdict failures.
