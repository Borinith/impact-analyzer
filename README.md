# Contract Impact Analyzer

Finds out whether a change to an API contract breaks the applications that consume it — and points at the exact lines that break, in repositories the producer team does not own.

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
2. **Retrieval** indexes consumer repositories — TypeScript *and* HTML templates — into semantic chunks (method, class, template element) and finds the chunks referencing affected identifiers.
3. **Judgement**: an LLM receives the diff plus the retrieved code and decides, per identifier, whether the consumer breaks.
4. **Validation**: every citation is checked against the retrieved evidence. Paths are shown to the model relative to the consumer root and restored on citation; a mistranscribed directory is repaired only when the file name is unique in the evidence, and the repair is recorded. Claims with invented locations are rejected. A verdict that cannot be grounded is downgraded to `uncertain`.

Output is a verdict with `file:line` citations, suitable for a pull-request comment.

## Business value

**Mechanism.** Detection moves from production to the producer's pull request, across repository boundaries, without requiring consumer teams to change anything.

**What it replaces.** Manual cross-repo grep, a QA cycle that discovers the break late, or an incident. The expensive part is not the fix — it is finding out.

**Why false alarms matter more than misses here.** A reviewer who sees one wrong "breaking" stops reading the rest. So `safe` is deliberately harder to emit than `breaking`: it requires at least one claim grounded in consumer code, and every affected identifier must be adjudicated. Adding an optional field is reported as "feature not adopted", not as a break.

**What is not proven.** No measurement of time saved, no false-positive rate at scale. Eight cases on one repository establish that the mechanism works, not that it pays for itself. Treat the ROI as a hypothesis with a plausible mechanism.

## Design principles

**The LLM never decides what changed.** That is deterministic. The model only answers "does this break the consumer", which genuinely requires judgement, and it must cite lines that exist in the evidence it was given.

**Evidence or silence.** Truncated context, exhausted output budget, unparseable output, or unadjudicated identifiers all force `uncertain`. A confident verdict built on code the model never saw is the exact failure this tool exists to prevent.

**Asymmetric error cost.** A missed break is expensive; a false alarm destroys trust. Guards downgrade `safe` aggressively and leave `breaking` intact.

**Three layers stay separate.** Universal rules live in the prompt, per-producer behavior in configuration, per-change facts in the diff. Merging the last two caused a mass false positive.

**Measure, do not assume.** Eighteen defects were found by metrics and failing cases rather than by inspection.

## Architecture and technology choices

| Component | Choice | Why |
|---|---|---|
| Service | NestJS + TypeScript | DI keeps corpus, verdict and LLM layers separable and testable |
| Storage & search | PostgreSQL + Drizzle | Full-text search with `ts_rank` in the same database; typed migrations; no separate search service to operate |
| TS chunking | tree-sitter | Retrieval units are semantic (method, class), not arbitrary line windows |
| HTML chunking | parse5 | Angular templates are real consumers; a regex would miss nested bindings |
| Retrieval | Postgres FTS, not embeddings | Deterministic, explainable, no vector infrastructure. Measured precision 1.000 — embeddings would add cost without a demonstrated need |
| Diff → verdict | Pure mapper | `SchemaDiff[]` becomes adjudicable units with generated facts; one bounded model call per schema |
| LLM | Provider-agnostic adapters | OpenAI-compatible (incl. local servers) and Anthropic; switching is configuration |
| Tests | Vitest | Deterministic tests, runnable without a model |
| PR feedback | GitHub webhook + comment service | Signature-verified; the deterministic graph comment posts without waiting for the model |
| Job queue | BullMQ + Redis | Indexing and adjudication outlive a process; an in-process promise is lost on restart with no record work was requested. Adjudication concurrency is 1 because a local model serves one request at a time |

Retrieval anchors and affected identifiers are kept apart: the schema name widens retrieval so declarations proving absence reach the context, while only changed identifiers must be adjudicated.

The deterministic layers are tested without any model call.

PR feedback is two-phase. The webhook verifies the signature, queues the work and returns `202`; indexing two snapshots and adjudicating each schema take minutes, while GitHub times a webhook out in seconds. The deterministic graph comment is published first, then republished after every verdict, so the reviewer sees impact within the indexing time and results accumulate.

Two queues with different concurrency: analysis at 3 (GitHub and Postgres, I/O-bound), adjudication at 1 (a local model serves one request at a time). One comment per pull request, upserted by marker. Completed verdicts are stored as job progress, so a restart resumes instead of repeating finished model calls — verified by killing the container mid-adjudication and observing the second schema computed while the first was not.

## Results

### Retrieval (deterministic)

Two identifiers from the consumer corpus, labelled by grep; prose comments excluded. Identifier names are anonymized here.

| query | chunks after dedup | precision | recall |
|---|---|---|---|
| field A | 9 | 1.000 | 1.000 |
| field B | 12 | 1.000 | 1.000 |

`recall@10` was 0.762 for field B: ten chunks did not cover every consumer line. That is why the context budget is measured in characters rather than a fixed top-k — a fixed k truncates silently, without recording what was lost, and the verdict would rest on invisible evidence.

### Verdicts (local 9B model, reasoning budget 4096)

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

Five of the eight still hit the server's forced wrap-up at 4096; three finished naturally. Label agreement is not soundness. `required property added` reached `breaking` only after producer semantics stated which types are reference types — before that it produced a false `safe`. Three cases carry documented reasoning defects; see Limitations.

The eight cases were re-measured after paths became root-relative in the prompt; no verdict flipped.

Two pairs rest on **identical retrieved evidence** and must yield opposite verdicts:

- optional added (safe) vs required added (breaking) — both cite a field absent from the consumer's interface.
- became optional (safe) vs became required (breaking) — both cite `string | null` and the same normalization line; retrieved context is byte-identical at 24 152 characters.

The verdict is driven by the direction of the change, not by the identifier or the shape of the evidence. A constant `breaking` scores 62.5%, a constant `safe` 37.5%.

### Reasoning cost tracks open questions and required checks

Two kinds of intervention moved deliberation in opposite directions:

| intervention | case | reasoning chars | change |
|---|---|---|---|
| supplied the missing rejection rule | three properties, budget 4096 | 17 969 → 12 172 | −32% |
| supplied the missing enum semantics | enum member added, budget 1024 | 4 640 → 3 246 | −30% |
| expanded the rule set (a)-(h) plus the safe-symmetry rule | enum member added, budget 1024 | 3 246 → 4 025 | +24% |

Closing an open question removes deliberation. Once value stability was stated, the model checked it and stopped: *"value stability IS stated. Good, no missingEvidence needed."* Adding a rule adds a check to perform, and checks cost deliberation.

The third row changed rules and standing statements together, so the +24% cannot be attributed to rules alone. Three data points, one repository — an interpretation, not a law.

### Guards in action

Four hallucination classes have been observed, all caught without trusting the model:

| citation | why rejected | outcome |
|---|---|---|
| line 231 of the list component attributed to a small models file | line outside every retrieved chunk | claim survived on its second citation |
| `…/medicine/medicine-type/medicine-type.model.ts` | inserted directory segment | **repaired** — the file name is unique in the evidence |
| `…/medicine/medicine.model.ts` for a `MedicineType` change | real file, absent from the evidence | rejected |
| `{"path": "Schema Medicine", "line": 0}` | the prompt's own section label cited as a file | rejected |

The third case is why resolution stays narrow. A name collision between `Medicine` and `MedicineType` led the model to cite a file it was never given; forgiving that would manufacture grounding. The second is a spelling error over code the model did receive, and forgiving it preserved a correct `safe` that had previously become a false `uncertain`.

### Tests

78 tests in 6 files, all passing without a model or a database:

| file | tests | covers |
|---|---|---|
| `contract-change.spec.ts` | 8 | diff → adjudicable units, requiredness distinctions |
| `verdict.aggregate.spec.ts` | 5 | status precedence; an unknown is never reported as safe |
| `verdict.renderer.spec.ts` | 12 | PR comment rendering, permalink pinning, metric placement |
| `verdict.parser.spec.ts` | 17 | JSON extraction, status and claim normalization |
| `context-builder.spec.ts` | 6 | whole-token matching, absolute line numbers |
| `verdict.validator.spec.ts` | 30 | citation validation, coverage, error-cost asymmetry |

The parser and validator were written and tested **before** the model was connected, so that when the model hallucinated there was already something to catch it.

## Defects found by measurement

Each was found by a metric or a failing case, not by inspection. Eleven of the eighteen were in our own code; seven were model behavior the guards caught.

**Retrieval and indexing**

- Dot-qualified access (`item.comment`) was invisible to the search index.
- HTML comments were indexed as code, producing false positives.
- HTML templates were not indexed at all — 8 consumer lines unreachable.
- Redundant parent chunks overflowed the budget and forced false `uncertain`.
- Substring term matching diverged from the index's whole-lexeme matching, keeping a parent chunk alive on a plural form and forcing false `uncertain`.
- Retrieval anchors were fed into the coverage check, demanding claims about the schema itself.

**Presentation and bookkeeping**

- Without line numbers the model counted lines itself and produced off-by-one citations. Numbering raised citation precision from 0.000 to 1.000.
- Greedy JSON extraction broke on braces in prose and discarded a correct `safe`.
- `missingEvidence` objects were silently dropped by a string-only filter.
- Change facts and standing producer behavior were merged into one block. The model read a long-standing rejection rule as newly introduced and declared six unchanged properties broken. Separating the sections and stating case-insensitive matching removed it.
- Progressive publication headlined `safe` while a schema was still pending — a confident verdict about a change not yet examined. A pending schema now blocks `safe` but not `breaking`.

**Model behavior caught by guards**

- An unsupported assumption supported a `safe` verdict: the model asserted that existing enum values were retained, which the facts never stated — and which matters, because inserting a member can shift implicit values. A rule for enum members plus an explicit semantics statement turned it into a cited assumption.
- A client-side rendering key was treated as a producer-validated name. `matColumnDef` and displayed-column lists never reach the producer, yet a claim asserted it rejects them. Rule (a) now requires a cited line showing transmission.
- A generic utility from an unrelated feature area was cited as evidence about the changed schema, and the validator passed it: the lines did contain the identifier.
- A type was misclassified to reach a permissive rule: `string` was labelled a value type so that "omitting a non-nullable value-type property is accepted" applied, producing a false `safe`. The same series classified `string` correctly elsewhere. Stating type kinds in producer semantics removed the freedom to choose.
- A mistranscribed directory made a correct `safe` unreachable: the claim's only citation was rejected, so nothing survived validation. Resolution by unique file name restored it, and the repair is recorded rather than silent.
- Under a name collision the model cited a different real file that was absent from the evidence. Root-relative paths plus recorded resolution turned the case `safe`; the wrong-file citation itself stays rejected.
- The model cited the prompt's own section label as a location: `{"path": "Schema Medicine", "line": 0}`. Rejected; the claim survived on its valid citations.

## Limitations

- **Citation precision is undefined for absence claims.** A claim proving an identifier is unused cannot cite a line containing it. Observed 0.000 on the enum case with five legitimate citations: the member appears nowhere in the corpus, so an on-target citation is impossible by construction. Across cases the value ranged 0.000-1.000; the low ones were correct behavior, not errors.
- **Precision measures token presence, nothing more.** It does not check that the file relates to the changed schema — a pluralization pipe from another feature area passed at 1.000. Nor that the claim obeys the prompt's rules: on the rename case five claims scored 1.000 while three asserted breaks the rules forbid — an empty rendered cell, and an extra request-body property whose rejection is not stated. The verdict stayed correct through the filter claim.
- **The output does not always carry what the reasoning established.** Three instances: prose named "lines 124-125, 139-140" while citing only 124 and 139; on `required property added` the reasoning separated existing items (which carry the new field forward and are safe) from newly created ones (which omit it and break), then emitted a single claim about *update* requests with empty `missingEvidence`; on the removal case a claim stating a path "cannot be asserted as breaking or safe" sat under a `breaking` heading. Verdicts were correct; the qualifications were not transmitted.
- **Parent deduplication removes call sites.** The model detects this and reports it in `missingEvidence`. A known loss, not a silent one.
- **An identifier absent from the corpus under-evidences its own case.** For a newly added required property, retrieval falls back to schema-name matches and misses the create path where the break occurs.
- **Verdicts move non-monotonically with reasoning effort.** More budget flipped `required property added` from `breaking` to a false `safe`; larger context cut claim count from 3 to 1; four extra prompt tokens at identical evidence cut deliberation 27% and flipped `safe` to `uncertain`. Under-budgeting forces false `uncertain`, and removing the cap produced no answer at all — reasoning scaled linearly with the budget (17.9k → 36.0k characters). Shortening paths cut context ~600 characters and *lengthened* deliberation on two cases. Budget is a knob to tune per model, not a quality guarantee. Per-schema decomposition is implemented; per-identifier is not.
- **Producer semantics must be authored.** They are not derivable from a diff. Without them the model correctly hedges. A wrong statement changes the expected verdict, so it must be verified against the producer.
- **The case set was authored by the prompt's author.** Eight cases, no held-out set, one repository, one stack (Angular). Producer and consumer live in the same repository, so cross-repository retrieval is supported by configuration but unmeasured. This validates the mechanism; it does not measure quality.

## Installation

### Prerequisites

- Node.js 26
- Docker
- A GitHub personal access token with read access to the repositories you analyze
- Either a local OpenAI-compatible server (Ollama, Atomic Chat, LM Studio) **or** an OpenAI/Anthropic API key
- A producer that commits its OpenAPI document to the repository (path set by `OPENAPI_PATH`); a schema generated only at runtime is not analyzable

### 1. Configure

```bash
cp .env.example .env
cp producer-semantics.example.json producer-semantics.json
```

Fill in `POSTGRES_PASSWORD`, `GITHUB_TOKEN`, `WEBHOOK_SECRET`, `REDIS_URL`, `TARGET_REPO`, `OPENAPI_PATH`, `OPENAPI_OWNER_PROJECT` and the LLM block. `CLIENT_ROOT` must point at the consumer code inside the repository.

`.env.example`:

```dotenv
# Configuration for database
DATABASE_URL=postgres://postgres:dev@localhost:5432/analyzer
POSTGRES_PASSWORD=dev

# Configuration for Redis
REDIS_URL=

# Fill in locally, do not commit
TARGET_REPO=
GITHUB_TOKEN=
WEBHOOK_SECRET=
OPENAPI_PATH=
OPENAPI_OWNER_PROJECT=

# Root of the consumer code inside the repository
CLIENT_ROOT=<your repository>/src/app

# OpenAI-compatible | Anthropic
LLM_API=openai-compatible
LLM_BASE_URL=http://127.0.0.1:1337/v1
LLM_MODEL=<your local model>
LLM_API_KEY=

# Context window you configured in your model server
LLM_CONTEXT_TOKENS=16384
# Covers reasoning + answer. Observed max output: 4755 tokens (reasoning 4096 + answer).
LLM_OUTPUT_RESERVE=4800
# System prompt + stack hints + facts, measured ~1200 tokens.
LLM_PROMPT_OVERHEAD_TOKENS=1500
# Deliberately conservative; measured 3.17. Kept low because context volume dilutes reasoning.
LLM_CHARS_PER_TOKEN=2.8
LLM_TIMEOUT_MS=600000
```

For a hosted provider change three lines:

```dotenv
LLM_BASE_URL=https://api.openai.com/v1
LLM_MODEL=<model>
LLM_API_KEY=sk-...
```

`producer-semantics.json` declares how the producer validates requests. These statements are not derivable from a schema diff and are authored once per producer:

```json
{
  "owner/name": {
    "statements": [
      "The producer exposes its data entity types directly through a generic CRUD controller; there is no separate request or response DTO, so a schema property and the columnName resolution target are the same property.",
      "The producer resolves filter and order columnName case-insensitively against the entity's properties.",
      "An unmatched columnName in a filter or order clause raises an exception; the request fails with a server error, it is not ignored.",
      "Omitting a non-nullable value-type property is accepted: the model binder assigns its default value.",
      "Every other requiredness case is rejected with 400: null for a non-nullable value type, and omitting or sending null for a non-nullable reference type.",
      "The producer assigns explicit numeric values to enum members; adding a member does not change existing values.",
      "In the producer, string properties are reference types; integer, number and boolean properties are value types."
    ]
  }
}
```

Without an entry the prompt states that no producer behavior beyond the change is known, and verdicts hedge instead of guessing. Verify each statement against the producer: a wrong one changes the verdict.

### 2. Start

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
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres -d analyzer"]
      interval: 3s
      retries: 20

  redis:
    image: redis:8-alpine
    ports: ["127.0.0.1:6379:6379"]
    command: ["redis-server", "--appendonly", "yes"]
    volumes:
      - redisdata:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 3s
      retries: 20

  app:
    build: .
    env_file: .env
    environment:
      DATABASE_URL: postgres://postgres:${POSTGRES_PASSWORD}@db:5432/analyzer
      LLM_BASE_URL: http://host.docker.internal:1337/v1
      REDIS_URL: redis://redis:6379
    extra_hosts:
      - "host.docker.internal:host-gateway"
    ports: ["3000:3000"]
    volumes:
      - ./producer-semantics.json:/app/producer-semantics.json:ro
    depends_on:
      db:
        condition: service_healthy
      redis:
        condition: service_healthy

volumes:
  pgdata19:
  redisdata:
```

`DATABASE_URL` and `LLM_BASE_URL` are overridden because inside the compose network `localhost` means the container itself: the database is `db`, and a model server running on the host is `host.docker.internal`.

`appendonly yes` and the volume are required together: without AOF a Redis restart empties the queue, which is exactly the loss the queue exists to prevent.

`Dockerfile`:

```dockerfile
FROM node:26-bookworm-slim AS builder
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
COPY tools/ ./tools/
RUN npm ci
COPY . .
RUN npm run grammar-smoke
RUN npm run build
RUN npm test
RUN npm prune --omit=dev && npm cache clean --force

FROM node:26-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/tools ./tools
RUN node tools/grammar-smoke.mjs
CMD ["sh", "-c", "npm run db:migrate && node dist/main.js"]
```

`bookworm-slim`, not alpine: tree-sitter builds through node-gyp, which regularly fails on musl. Migrations run on start so there is no separate step to forget.

For development without Docker, run only the database and start the app locally:

```bash
docker compose up -d --wait db redis
npm ci && npm run db:migrate && npm run start:dev
```

`db:migrate` runs `tools/migrate.mjs`, the same migrator the container uses, so local and containerized runs apply migrations identically.

Configuration is validated at boot: a missing provider, model or URL fails immediately with a named variable, not at the first request. Transport failures name the endpoint and the remedy instead of reporting `fetch failed`.

### 3. Index a consumer snapshot

```bash
curl -X POST http://localhost:3000/retrieval/ingest \
  -H "Content-Type: application/json" \
  -d '{"repo":"owner/name","commitSha":"<sha>"}'
```

Returns a `runId`. The corpus and the schema graph share it, so a verdict never mixes snapshots.

### 4. Ask for a verdict

`verdict.json`:

```json
{
  "runId": 1,
  "change": {
    "schema": "Order",
    "affected": ["note"],
    "facts": "Schema Order: property 'note' removed."
  }
}
```

```bash
curl -X POST http://localhost:3000/retrieval/verdict \
  -H "Content-Type: application/json" -d @verdict.json
```

- `schema` — retrieval anchor, so declarations proving absence reach the context
- `affected` — changed identifiers; each must be adjudicated or the verdict is downgraded
- `facts` — only what is **new** in this diff
- `standing` — optional override; otherwise taken from `producer-semantics.json`

Facts and standing behavior are rendered as separate labelled sections. Merging them let the model read a long-standing rule as newly introduced.

### 5. Receive pull requests

In the producer repository add a webhook:

| field | value |
|---|---|
| Payload URL | `https://<reachable-host>/webhook/github` |
| Content type | `application/json` — form encoding changes the raw body and breaks the signature |
| Secret | the same value as `WEBHOOK_SECRET` |
| Events | `Pull requests` |

GitHub must reach the application; a local instance needs a tunnel. The controller returns `202` for every delivery, including actions it ignores, so a green delivery does not mean work was queued — check the log for `queued analysis`.

To replay a delivery without GitHub, save its payload and sign it locally: `node tools/replay-webhook.mjs`.

### Verify the installation

```bash
npm test          # 78 tests, no model required
```

Then check retrieval before involving the model:

```bash
curl "http://localhost:3000/retrieval/context?run=1&q=<identifier>"
```

Non-empty `chunks` and `dropped: []` mean the corpus and budget are healthy.

## Configuration reference

| Variable | Meaning |
|---|---|
| `REDIS_URL` | Queue broker; in compose overridden to `redis://redis:6379` |
| `WEBHOOK_SECRET` | HMAC secret for the GitHub webhook; must match the repository's webhook settings |
| `CLIENT_ROOT` | Consumer root inside the repository. Also stripped from paths shown to the model and restored on citation |
| `LLM_CONTEXT_TOKENS` | Window configured in your model server. Must match, or the server truncates silently |
| `LLM_OUTPUT_RESERVE` | Tokens reserved for reasoning + answer; also sent as `max_tokens` |
| `LLM_PROMPT_OVERHEAD_TOKENS` | Reserve for system prompt, stack hints and facts |
| `LLM_CHARS_PER_TOKEN` | Conservative estimate for budgeting; actual usage is checked after each call |
| `LLM_TIMEOUT_MS` | Headers/body timeout. Node's 300s default is too short for a cold local model |

Context budget is derived, not hardcoded:
`(context − output reserve − prompt overhead) × chars per token`.

The **reasoning budget** is a separate setting in your model server, not an API parameter. It caps deliberation; `LLM_OUTPUT_RESERVE` caps deliberation plus the answer together.

## Roadmap

- **Per-identifier decomposition**, justified by two measurements but not implemented.
- **Call-site retrieval**, so deduplication stops losing the transmission path.
- **A held-out case set and a second repository**, to test the universality claim.
- **Citing chunks by index instead of path**, removing transcription entirely. Not obviously better: a wrong index is silently valid and points at a real but unintended file, whereas a wrong path is detectable.
- **Classifying transport failures as retryable.** A per-change catch currently turns a model outage into a permanent `uncertain`, so the queue's `attempts: 3` never fires for verdict failures.
