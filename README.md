# ca-opencode — OpenCode BYO adapter for kagent

A [kagent](https://kagent.dev) **Bring-Your-Own-Agent (BYOA)** adapter that runs the
[OpenCode](https://opencode.ai) coding agent inside an Agent Substrate actor and serves
it over the A2A gRPC contract kagent requires. Sibling of
[ca-omp](https://github.com/andreaswachs/ca-omp) (same BYOA wire contract, different
harness) — the two are deployed side by side to compare harness performance under
kagent: see [BENCHMARK.md](BENCHMARK.md) (**~2.7x faster per turn than omp**).

## What it does

kagent's `byo` harness runs an arbitrary container image and talks to it over A2A
(`lf.a2a.v1.A2AService` on port 80, gRPC; readiness on `:8081/readyz`). This repo
is that container image, built with BunJS:

- **A2A gRPC server** (`src/server.ts`) — implements `SendMessage`,
  `SendStreamingMessage`, `GetTask`, `CancelTask` over `@grpc/grpc-js`, mirroring
  the event semantics of kagent's Go helper (submitted task → working status →
  artifact updates → completed status).
- **Task store client** (`src/taskstore.ts`) — persists every task transition to
  kagent's private `kagent.runtime.v1.TaskStoreService` (CreateTask/UpdateTask/
  SettleTask) with the gateway's dispatch fence.
- **Bootstrap** (`src/bootstrap.ts`) — fetches the revision's immutable config
  bundle from `KAGENT_BOOTSTRAP_JSON`, verifies the SHA-256 digest, caches it at
  `/data/kagent/bootstrap/bundle.pb`, and writes `/config/config.json` +
  `/config/agent-card.json`.
- **OpenCode runner** (`src/runner.ts`) — manages one `opencode serve` child on
  localhost HTTP and drives turns: idempotent session create (`ses_<context-uuid>`),
  prompt, long-poll wait, transcript read. Turns on one session are serialized
  (kagent's invoke path double-dispatches); sessions are independent.
- **Config translation** (`src/opencode-config.ts`) — renders kagent's compiled
  ModelConfig into OpenCode's config JSON (custom provider with `baseURL`, explicit
  models — no discovery probes, permission rules allowing the coding tools since
  server mode has nobody to answer prompts, kagent's system prompt as the `build`
  agent's prompt).

## Why OpenCode

omp's remaining warm-turn latency under kagent is dominated by its ~13s
CPU-bound process startup (~40 phases of capability discovery), paid on every
turn because the actor is checkpointed after each one. OpenCode's server boots
in ~0.2s and stores sessions in SQLite under the durable `/data` volume
(XDG_DATA_HOME), so a restored actor reattaches to existing transcripts
without repaying process-memory startup.

## Layout

```
src/
  index.ts            entrypoint: bootstrap, config, readiness, A2A
  server.ts           A2A gRPC service (task lifecycle + task-store persistence)
  runner.ts           opencode serve child + turn protocol
  opencode-config.ts  kagent ModelConfig -> OpenCode config JSON
  config.ts           kagent ADKConfig parser
  sessions.ts         context_id -> ses_<uuid> mapping, /data dirs
  taskstore.ts        kagent.runtime.v1.TaskStoreService client
  bootstrap.ts        KAGENT_BOOTSTRAP_JSON bundle fetch/verify/cache
proto/                A2A + task-store + bootstrap protos
deploy/harness.yaml   Harness + AgentTemplate + Agent for kagent
```

## Development

```sh
bun install
bun run src/index.ts          # opaque mode without KAGENT_BOOTSTRAP_JSON
bun test
```

The image is built on CI (push to main) for linux/arm64 and pushed to
`ghcr.io/andreaswachs/ca-opencode`; `deploy/harness.yaml` pins it by digest.
