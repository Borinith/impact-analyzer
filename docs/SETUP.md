# Setup

Back to [README](../README.md).

## Prerequisites

- Node.js 26
- Docker
- A GitHub personal access token with read access to the repositories you analyze
- Either a local OpenAI-compatible server (Ollama, Atomic Chat, LM Studio) **or** an OpenAI/Anthropic API key
- A producer that commits its OpenAPI document to the repository (path set by `OPENAPI_PATH`); a schema generated only at runtime is not analyzable

## 1. Configure

```bash
cp .env.example .env
cp producer-semantics.example.json producer-semantics.json
```

Fill in `POSTGRES_PASSWORD`, `GITHUB_TOKEN`, `WEBHOOK_SECRET`, `REDIS_URL`, `TARGET_REPO`, `OPENAPI_PATH`, `OPENAPI_OWNER_PROJECT` and the LLM block. `CLIENT_ROOT` must point at the consumer code inside the repository.

`.env.example`:

```ini
# Configuration for database
DATABASE_URL=postgres://postgres:dev@localhost:5432/analyzer
POSTGRES_PASSWORD=dev

# Configuration for Redis
REDIS_URL=redis://localhost:6379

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

```ini
LLM_BASE_URL=https://api.openai.com/v1
LLM_MODEL=<model>
LLM_API_KEY=sk-...
```

### Producer semantics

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

## 2. Start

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

`DATABASE_URL`, `LLM_BASE_URL` and `REDIS_URL` are overridden because inside the compose network `localhost` means the container itself: the database is `db`, the queue is `redis`, and a model server running on the host is `host.docker.internal`.

`appendonly yes` and the volume are required together: without AOF a Redis restart empties the queue, which is exactly the loss the queue exists to prevent.

A local model server must listen on an interface the container can reach, not only `127.0.0.1` — otherwise the error is a connection refusal that looks like the server being down.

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

### Development without Docker

Run the database and the queue, then start the app locally:

```bash
docker compose up -d --wait db redis
npm ci && npm run db:migrate && npm run start:dev
```

`db:migrate` runs `tools/migrate.mjs`, the same migrator the container uses, so local and containerized runs apply migrations identically.

Configuration is validated at boot: a missing provider, model or URL fails immediately with a named variable, not at the first request. Transport failures name the endpoint and the remedy instead of reporting `fetch failed`.

## 3. Index a consumer snapshot

```bash
curl -X POST http://localhost:3000/retrieval/ingest \
  -H "Content-Type: application/json" \
  -d '{"repo":"owner/name","commitSha":"<sha>"}'
```

Returns a `runId`. The corpus and the schema graph share it, so a verdict never mixes snapshots.

## 4. Ask for a verdict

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
- `facts` — only what is new in this diff
- `standing` — optional override; otherwise taken from `producer-semantics.json`

Facts and standing behavior are rendered as separate labelled sections. Merging them let the model read a long-standing rule as newly introduced.

## 5. Receive pull requests

In the producer repository add a webhook:

| field | value |
|---|---|
| Payload URL | `https://<reachable-host>/webhook/github` |
| Content type | `application/json` — form encoding changes the raw body and breaks the signature |
| Secret | the same value as `WEBHOOK_SECRET` |
| Events | `Pull requests` |

GitHub must reach the application; a local instance needs a tunnel. The controller returns `202` for every delivery, including actions it ignores, so a green delivery does not mean work was queued — check the log for `queued analysis`.

### Replaying a delivery locally

Separates two failures that look identical from GitHub's side: the delivery never arriving, and the application rejecting it. Save the payload from the delivery's Request tab as `tools/pr-payload.json` (gitignored — it contains author logins, commit messages and file lists), then:

```bash
node tools/replay-webhook.mjs tools/pr-payload.json
```

The script signs the body with `WEBHOOK_SECRET` from `.env` and prints the action, PR number and both SHAs before sending. `tools/pr-payload.example.json` shows the minimum shape.

Two things to know when repeating a replay:

- A job id includes the head SHA, so re-adding a completed job is silently ignored. Reset queue state with `docker compose exec redis redis-cli flushdb` — only BullMQ lives there; runs and corpus are in Postgres.
- Publication is skipped when the pull request has moved past the payload's head SHA, so an old payload will queue work but post nothing.

## Verify the installation

```bash
npm test
```

Then check retrieval before involving the model:

```bash
curl "http://localhost:3000/retrieval/context?run=1&q=<identifier>"
```

Non-empty `chunks` and `dropped: []` mean the corpus and budget are healthy.

Queue registration and worker startup:

```bash
docker compose exec redis redis-cli keys "bull:*"
```

`meta` and `stalled-check` for both queues confirm registration; `id` and `wait` appear once work is queued.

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

```
(context − output reserve − prompt overhead) × chars per token
```

The reasoning budget is a separate setting in your model server, not an API parameter. It caps deliberation; `LLM_OUTPUT_RESERVE` caps deliberation plus the answer together.
