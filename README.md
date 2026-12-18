# Contract Impact Analyzer

Finds out whether a change to an API contract breaks the applications that consume it — and points at the exact lines that break, in repositories the producer team does not own.

## The problem

A producer removes a field from a response schema. The consumer's TypeScript keeps compiling. The consumer's tests keep passing. Production breaks.

It breaks because the coupling is invisible to the compiler:

```ts
// base-entity.component.ts:231 — a string literal, not a typed reference
out.push({ columnName: 'Comment', valueType: ValueTypeEnum.String, ... });
```

```html
<!-- medicine.component.html:239 — a template binding, not TypeScript at all -->
<mat-header-cell mat-sort-header="Comment">
```

```ts
// medicine.model.ts — an interface, erased at runtime; it strips nothing
interface Medicine { comment: string | null; }
```

None of these three produce a compile error when the producer drops `comment`. The filter clause is rejected at runtime, the column renders empty, and typed values are silently discarded. The failure surfaces in QA or in production, days after the merge that caused it.

Manual detection means grepping every consumer repository for every changed identifier, knowing which hits are real couplings and which are prose. It does not scale, and it is not done consistently.

## What it does

1. **Static analysis** builds a schema graph from the producer at two commits and diffs it: properties added, removed, renamed, retyped; endpoints and their payload types.
2. **Retrieval** indexes consumer repositories — TypeScript *and* HTML templates — into semantic chunks (method, class, template element) and finds the chunks that reference the affected identifiers.
3. **Judgement**: an LLM receives the diff plus the retrieved code and decides, per identifier, whether the consumer breaks.
4. **Validation**: every citation is checked against the retrieved evidence. Claims with invented locations are rejected. A verdict that cannot be grounded is downgraded to `uncertain` rather than emitted.

Output is a verdict with file: line citations, suitable for a pull-request comment.

## Business value

**Mechanism.** The tool moves detection from production to the producer's pull request, across repository boundaries, without requiring consumer teams to change anything.

**What it replaces.** Manual cross-repo grep, a QA cycle that discovers the break late, or an incident. The expensive part is not the fix — it is finding out.

**Why false alarms matter more than misses here.** A reviewer who sees one wrong "breaking" stops reading the rest. So `safe` is deliberately harder to emit than `breaking`: it requires at least one claim grounded in consumer code, and every affected identifier must be adjudicated. Adding an optional field is reported as "feature not adopted", not as a break.

**What is not proven.** No measurement of time saved, no false-positive rate at scale. Five verdict cases on one repository establish that the mechanism works, not that it pays for itself. Treat the ROI as a hypothesis with a plausible mechanism.

## Design principles

**The LLM never decides what changed.** That is deterministic. The model only answers "does this break the consumer", which genuinely requires judgement, and it must cite lines that exist in the evidence it was given.

**Evidence or silence.** Truncated context, exhausted output budget, unparseable output, or unadjudicated identifiers all force `uncertain`. A confident verdict built on code the model never saw is the exact failure this tool exists to prevent.

**Asymmetric error cost.** A missed break is expensive; a false alarm destroys trust. Guards therefore downgrade `safe` aggressively and leave `breaking` intact.

**Measure, do not assume.** Nine defects were found by metrics and failing cases rather than by inspection. Several were in our own bookkeeping, not in the model.

## Architecture and technology choices

| Component | Choice | Why |
|---|---|---|
| Service | NestJS + TypeScript | DI keeps the corpus, verdict and LLM layers separable and testable |
| Storage & search | PostgreSQL + Drizzle | Full-text search with `ts_rank` in the same database; typed migrations; no separate search service to operate |
| TS chunking | tree-sitter | Retrieval units are semantic (method, class), not arbitrary line windows |
| HTML chunking | parse5 | Angular templates are real consumers; a regex would miss nested bindings |
| Retrieval | Postgres FTS, not embeddings | Deterministic, explainable, no vector infrastructure. Measured precision 1.000 — embeddings would add cost without a demonstrated need |
| LLM | Provider-agnostic adapters | OpenAI-compatible (incl. local servers) and Anthropic; switching is configuration |
| Tests | Vitest | 35 deterministic tests, runnable without a model |

The deterministic layers are tested without any model call. The parser and validator were written and tested **before** the model was connected, so that when the model hallucinated, there was already something to catch it.

## Results

### Retrieval (deterministic)

| query | chunks after dedup | precision | recall |
|---|---|---|---|
| `comment` | 9 | 1.000 | 1.000 |
| `expirationDate` | 12 | 1.000 | 1.000 |

Ground truth labelled by grep; prose comments excluded. `recall@10` was 0.762 for `expirationDate`, which is why the context budget is measured in characters rather than a fixed top-k.

### Verdicts (local 9B model, reasoning budget 1024)

| contract change | expected | result | output tokens |
|---|---|---|---|
| property removed | breaking | breaking | 1444 |
| three properties at once | breaking | breaking | 2136 |
| optional property added | safe | safe | 2138 |
| required property added | breaking | breaking | 1426 |
| property renamed | breaking | breaking | 1164 |

The optional/required pair is the important one: both verdicts rest on the *same* structural evidence — a field absent from the consumer's interface — yet must differ. A constant `breaking` would fail the optional case.

Latency ~65s per verdict at ~24 tok/s. Zero hallucinated citations in the final runs; one hallucinated path (a duplicated directory segment) was caught and rejected earlier.

### Tests

35 unit tests: parser 12, validator 17, context builder 6.

### Defects found by measurement

1. Dot-qualified access (`item.comment`) was invisible to the search index.
2. HTML comments were indexed as code, producing false positives.
3. HTML templates were not indexed at all — 8 consumer lines unreachable.
4. Redundant parent chunks overflowed the budget and forced false `uncertain`.
5. Without line numbers the model counted lines itself and produced off-by-one citations. Numbering raised citation precision from 0.000 to 1.000.
6. Substring term matching diverged from the index's whole-lexeme matching, keeping a parent chunk alive on a plural form and forcing false `uncertain`.
7. Greedy JSON extraction broke on braces in prose and discarded a correct `safe`.
8. Retrieval anchors were fed into the coverage check, demanding claims about the schema.
9. `missingEvidence` objects were silently dropped by a string-only filter.

## Limitations

- **Citation precision is structurally biased.** Claims proving *absence* cite an interface declaration; claims proving *transmission* cite a call site. Neither line contains the queried identifier. Observed 0.18-1.000; low values were legitimate citations, not errors.
- **Parent deduplication removes call sites.** The model detects this and reports it in `missingEvidence`. A known loss, not a silent one.
- **Context volume dilutes reasoning depth.** At equal reasoning budget, 17.6k characters yielded 3 claims while 24.8k yielded 1. Per-identifier decomposition is the indicated scaling path; not implemented.
- **Reasoning budget is a quality knob.** Under-budgeting produces false `uncertain`. Removing the cap does not help: reasoning scaled linearly with the budget (17.9k → 36.0k characters) and produced no answer at all.
- **Producer semantics must be supplied in `facts`.** Without them the model correctly hedges. This was our gap, not a model failure.
- **One stack, one repository, one snapshot.** Stack detection has a single verified rule (Angular). No cross-repository validation.
- **The three-property case was not re-run** after the rule forbidding unsupported producer-behavior claims was added. One fabricated causal claim was observed there; its removal is unverified.

## Installation

### Prerequisites

- Node.js 20+
- Docker (for PostgreSQL)
- A GitHub personal access token with read access to the repositories you analyze
- Either a local OpenAI-compatible server (Ollama, Atomic Chat, LM Studio) **or** an OpenAI/Anthropic API key

### 1. Database

```bash
docker compose up -d
```

`docker-compose.yml`:

```yaml
services:
  db:
    image: postgres:19
    environment:
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: analyzer
    ports: ["127.0.0.1:5432:5432"]
    volumes:
      - pgdata19:/var/lib/postgresql

volumes:
  pgdata19:
```

### 2. Configure

```bash
cp .env.example .env
```

Fill in `GITHUB_TOKEN` and the LLM block. Everything else has working defaults.

`.env.example`:

```dotenv
DATABASE_URL=postgres://postgres:dev@localhost:5432/analyzer
GITHUB_TOKEN=

# Root of the consumer code inside the repository
CLIENT_ROOT=<your repository>/src/app

# OpenAI-compatible | Anthropic
LLM_API=openai-compatible
LLM_BASE_URL=http://127.0.0.1:1337/v1
LLM_MODEL=<your local model>
LLM_API_KEY=

# Context window you configured in your model server
LLM_CONTEXT_TOKENS=16384
# Covers reasoning + answer. Observed max output: 2138 tokens.
LLM_OUTPUT_RESERVE=3072
# System prompt + stack hints + facts, measured ~330 tokens.
LLM_PROMPT_OVERHEAD_TOKENS=600
# Conservative planning estimate; measured 3.7. Verified against usage after each call.
LLM_CHARS_PER_TOKEN=2.8
LLM_TIMEOUT_MS=600000
```

For a hosted provider change three lines:

```dotenv
LLM_BASE_URL=https://api.openai.com/v1
LLM_MODEL=<model>
LLM_API_KEY=sk-...
```

### 3. Install and run

```bash
npm ci
npm run db:migrate
npm run start:dev
```

Configuration is validated at boot: a missing provider, model or URL fails immediately with a named variable, not at the first request.

### 4. Index a consumer snapshot

```bash
curl -X POST http://localhost:3000/retrieval/ingest \
  -H "Content-Type: application/json" \
  -d '{"repo":"owner/name","commitSha":"<sha>"}'
```

Returns a `runId`. The corpus and the schema graph share it, so a verdict never mixes snapshots.

### 5. Ask for a verdict

`verdict.json`:

```json
{
  "runId": 1,
  "affected": ["comment"],
  "anchors": ["Medicine"],
  "facts": "Schema Medicine: property 'comment' removed (was nullable string). The producer rejects filter and order clauses whose columnName does not match a defined property."
}
```

```bash
curl -X POST http://localhost:3000/retrieval/verdict \
  -H "Content-Type: application/json" -d @verdict.json
```

`affected` are the changed identifiers — each must be adjudicated. `anchors` only widen retrieval so that declarations proving absence reach the context.

### Verify the installation

```bash
npm test          # 35 tests, no model required
```

Then check retrieval before involving the model:

```bash
curl "http://localhost:3000/retrieval/context?run=1&q=comment"
```

Non-empty `chunks` and `dropped: []` mean the corpus and budget are healthy.

## Configuration reference

| Variable | Meaning |
|---|---|
| `LLM_CONTEXT_TOKENS` | Window configured in your model server. Must match, or the server truncates silently |
| `LLM_OUTPUT_RESERVE` | Tokens reserved for reasoning + answer; also sent as `max_tokens` |
| `LLM_PROMPT_OVERHEAD_TOKENS` | Reserve for system prompt, stack hints and facts |
| `LLM_CHARS_PER_TOKEN` | Conservative estimate for budgeting; actual usage is checked after each call |
| `LLM_TIMEOUT_MS` | Headers/body timeout. Node's 300s default is too short for a cold local model |

Budget is derived, not hardcoded:
`(context − output reserve − prompt overhead) × chars per token`.

## Roadmap

- **One-command check.** Today the user orchestrates ingest → diff → verdict over HTTP. A single `npm run check -- --repo owner/name --base <sha> --head <sha>` should do all of it and print a PR-ready comment.
- **PR comment rendering.** Verdicts are JSON; the reviewer-facing markdown is not built.
- **Per-identifier decomposition**, justified by two measurements but not implemented.
- **Call-site retrieval**, so deduplication stops losing the transmission path.
- **A second stack and a second repository**, to test the universality claim.
