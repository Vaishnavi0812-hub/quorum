# Quorum

**Consensus-gated autonomy for back-office operations.** AI agents resolve operational tickets end to end, in retail (refunds, exchanges, cancellations, address changes) and airline operations (flight changes, cancellations, baggage, compensation, bookings). A change is committed to the system of record only when independent agents, running on different model providers in isolated sandboxes, converge on the *same state change* and that change passes deterministic business invariants. When they disagree, the field-level disagreement is shown to a human operator.

Built for the Zyrelyx Global AI Hackathon (December 2026). Everything runs on free model tiers.

---

## The problem

Companies want agents that *do* back-office work instead of drafting replies, but a single agent with write access is unsafe:

- On τ²-bench retail, success on a single attempt is far higher than success across 8 repeated attempts. The same agent, given the same ticket, often does something different ([τ²-bench](https://github.com/sierra-research/tau2-bench)).
- Agents report success when the state change is wrong. A plausible transcript doesn't prove a correct effect.
- So teams fall back to human approval of every action, which removes most of the value.

What's missing is a **selective-autonomy** mechanism. The system should commit by itself exactly when it has strong evidence the change is right, and route everything else to a human. That routing should come with a precise reason, not a confidence score.

## The idea

> Compare agents by the **effect** they would have on the world, not by what they say.

Each ticket is resolved by N=3 resolver agents. Each runs a model from a different vendor (by default OpenAI gpt-oss-120b and Alibaba Qwen 3.8 27B on Groq's free tier, and NVIDIA Nemotron 3.5 on OpenRouter's free tier), in its own copy-on-write fork of the database. Each fork produces a **canonical state diff**. Diffs are fingerprinted (SHA-256 of sorted, normalized JSON), so two agents that took different routes to the same end state agree. A deterministic **arbiter** then:

1. Clusters the forks by fingerprint and applies the quorum rule (k-of-n, majority or unanimous).
2. Runs **net-effect invariants** on the winning diff:
   - customer scope;
   - immutable fields;
   - legal status transitions;
   - money conservation (refunds ≤ payments, gift-card balance moves exactly by its ledger);
   - refund destination.

   This catches a wrong change that every agent agrees on (correlated error).
3. Applies a **risk tier**. Consensus on a change that moves more money than `QUORUM_AUTO_COMMIT_LIMIT` still requires a human.
4. Commits with **serializable optimistic concurrency** (read-set and write-set versions re-validated in one transaction, ticket id as idempotency key), or escalates with a **field-level divergence report** such as "agent A refunds to the gift card, agents B and C to the original card".

Operator approval is not a rubber stamp. The approved plan is re-executed against current state, and committed only if it reproduces the exact fingerprint the operator saw.

## One engine, two industries

The engine (intake, forks, resolvers, arbiter, commit, operator replay) knows nothing about any business. A **domain** plugs in its tools, invariants, authentication, context builder and ticket-mode policy ([backend/quorum/domain/base.py](backend/quorum/domain/base.py)). Two domains ship, both on τ²-bench data:

| | Retail | Airline |
|---|---|---|
| Entities | users, orders, products | users, reservations, flights (2,800 records) |
| Actions | cancel, modify, return, exchange, change address | book, cancel, change flights or cabin, add bags, change passengers, issue compensation |
| Authentication | email, or name + zip | user id, cross-checked against any name in the ticket |
| Invariants | 5 | 8 |

The airline domain is the harder one, and the reason the invariants exist. Its policy says outright that **the booking API does not check the rules** ("the agent must make sure the rules apply before calling the API"): who may cancel (booked within 24 h, airline-cancelled flight, business cabin, or insured), that basic economy flights cannot be changed, that cabins cannot change after a segment has flown, how many free bags each membership tier gets, which payment mixes a booking may use, and when compensation is allowed and how much. In Quorum those rules are deterministic checks on the complete before/after state of every proposed change ([backend/quorum/domain/airline/invariants.py](backend/quorum/domain/airline/invariants.py)), so a cancellation outside policy or an invented compensation claim is blocked even if every agent agrees to it. Resolvers also receive the policy facts precomputed from the database (whether a booking is within 24 h, which segments have flown, were cancelled or are delayed, each reservation's free-bag allowance) instead of deriving them from dates.

One judgment stays with the agents: whether a cancellation reason is covered by insurance (health or weather). The invariant accepts an insured cancellation; quorum agreement decides it.

## What is novel here (and what isn't)

Self-consistency voting, multi-agent debate, sandboxed/transactional agent execution and runtime policy checks all exist. The papers and products we reviewed are in [docs/01-research-and-ideation.md](docs/01-research-and-ideation.md). As far as we found, existing work votes on *answers* or checks *individual actions*. Quorum's contribution is the combination:

- **Agreement on canonicalized side effects** across heterogeneous providers. This is a correctness signal that does not depend on model self-reports.
- **Deterministic net-effect invariants** as a backstop for correlated errors.
- **Disagreement as the escalation interface.** The human sees exactly which fields the agents disagree on.
- **Measured as selective autonomy.** We report precision-when-autonomous vs. deferral rate against single-agent baselines on the same runs, not just accuracy.

## Architecture

```
ticket (untrusted text, Idempotency-Key)
  │
  ├─ Intake agent ─────────── 1 LLM call: identity + requests + manipulation flag
  ├─ Authenticate ─────────── deterministic, per domain → exactly one customer
  ├─ Precedent recall ─────── BM25 over past operator decisions (advisory)
  │
  ├─ Resolver A (provider 1) ┐  each: compact context → plan (JSON tool calls)
  ├─ Resolver B (provider 2) ├→ executed all-or-nothing in its own fork
  ├─ Resolver C (provider 3) ┘  tool rejection → rollback → revise (≤4 turns)
  │
  ├─ Arbiter (deterministic) ─ fingerprint clusters · quorum · domain invariants · risk tier
  │
  └─ commit (serializable OCC, exactly-once)  |  needs_review → operator
                                                 approve (fingerprint-checked replay)
                                                 / reject / override + note → precedent
```

| Layer | Implementation |
|---|---|
| Forks and diffs | [backend/quorum/store.py](backend/quorum/store.py): lazy copy-on-write `Fork` with read-set versions, `diff()` → canonical `EntityChange`s, `fingerprint()` |
| Domain contract | [backend/quorum/domain/base.py](backend/quorum/domain/base.py), [toolkit.py](backend/quorum/domain/toolkit.py): typed tool registry (READ/WRITE) with nested argument validation |
| Tools | [retail/tools.py](backend/quorum/domain/retail/tools.py), [airline/tools.py](backend/quorum/domain/airline/tools.py): every call bound to the authenticated customer (`ScopeError`); bookings create entities inside the fork |
| Invariants | [retail/invariants.py](backend/quorum/domain/retail/invariants.py), [airline/invariants.py](backend/quorum/domain/airline/invariants.py) |
| Agents | [backend/quorum/agents.py](backend/quorum/agents.py): intake and plan-and-execute resolver, structured JSON outputs validated with pydantic plus one repair round |
| Arbiter | [backend/quorum/arbiter.py](backend/quorum/arbiter.py) |
| Orchestration | [backend/quorum/orchestrator.py](backend/quorum/orchestrator.py): worker pool, parallel resolvers, provider failover, stale-commit retry, crash recovery, operator decisions, event bus |
| Model access | [backend/quorum/llm.py](backend/quorum/llm.py): one OpenAI-compatible client for all free providers; pacing, 429/quota parking, exponential backoff with jitter, distinct-provider assignment |
| Persistence | [backend/quorum/db.py](backend/quorum/db.py): SQLAlchemy Core async; SQLite locally, Postgres in production; entities, tickets, runs, events, commits, precedents |
| Memory | [backend/quorum/memory.py](backend/quorum/memory.py): BM25 precedent store per workspace |
| API | [backend/quorum/api.py](backend/quorum/api.py): FastAPI, SSE event stream, signed operator sessions, per-IP rate limit; serves the UI |
| UI | [frontend/](frontend/): Next.js static export, Tailwind, Motion. Live resolver lanes, fingerprint glyphs, diff tables, divergence review, state inspector |

**Why multiple agents?** Agreement is evidence only when errors are independent. One model sampled three times shares its blind spots, so the resolvers use different vendors' models, isolated forks, and no shared scratchpad. The multi-agent structure *is* the verification mechanism; it is not there for decoration.

**Why so few LLM calls?** Free tiers allow roughly 1 request/second and a few hundred to a thousand requests per day. A ticket costs about 4–7 calls in total. Authentication, context building, diffing, voting, invariants and commits are all deterministic code.

### Reliability and security

- **Crash safety.** Nothing is committed before the arbiter decides. Interrupted tickets are re-queued on startup. Commits are exactly-once per ticket.
- **Concurrency.** Two tickets touching the same order cannot both commit against stale reads. The loser gets `StaleStateError` and is re-resolved on fresh state. A new booking is an insert at version 0, so two identical bookings staged at once cannot both commit, and a flight whose status changed after the invariants read it makes the commit stale.
- **Provider failure.** Rate limits and timeouts trigger backoff. Exhausted daily quotas park the provider, and a resolver fails over to another one. If no provider is available, the ticket waits (`waiting_quota`) instead of failing.
- **Prompt injection.** Ticket text is delimited as data, and heuristic patterns plus the intake agent flag manipulation. A flagged ticket can never auto-commit, and scoped tools make cross-customer actions impossible regardless of the prompt.
- **Least privilege.** Read tools are allowed only during lookups and write tools only inside plans. Unknown tools and malformed arguments are rejected before execution.
- **Audit.** Every step is a persisted event. Commits record the actor (`quorum` or the operator name), versions and ticket.

## Evaluation

**Benchmark.** τ²-bench (Sierra Research, MIT licence) in *ticket mode*. Each task's customer information and request are sent verbatim as an asynchronous ticket, with no conversation. Tasks whose outcome depends on dialogue ("if the agent asks…") are excluded by a documented regex ([backend/quorum/benchmark.py](backend/quorum/benchmark.py)) before any model runs. Ground truth is the task's expected write actions replayed through our own tools, and a resolution is correct iff its fingerprint equals the ground-truth fingerprint.

- **Retail:** 58 of 114 tasks remain (36 train / 22 test).
- **Airline:** airline tasks keep essential facts (which card, which flight) in their instructions, so the ticket includes them, and every task with a conditional in them is excluded. 12 of 50 tasks remain (6 train / 6 test); half of them expect a refusal (no change), which tests whether a false or out-of-policy request gets through.

**Metrics** (single-agent baselines and Quorum are scored on the *same* resolver runs):

- correct / harmful (committed a wrong change) / deferred to a human;
- precision when autonomous;
- authentication accuracy;
- LLM calls, tokens and latency per ticket.

**Retail results: held-out run 1** (22 test-split tasks; raw records in [backend/eval/results/](backend/eval/results/)):

| Policy | Correct | Harmful (wrong change committed) | Deferred to a human | Precision when autonomous |
|---|---|---|---|---|
| gpt-oss-120b alone | 64% | 4.5% | 32% | 93% |
| Qwen 3.8 27B alone | 41% | 0% | 59% | 100% |
| Nemotron 3.5 alone | 41% | 18% | 41% | 69% |
| **Quorum, 2 of 3 + invariants** | **64%** | **4.5%** | **32%** | **93%** |
| Quorum, all responding agents (at least 2) | 45% | 4.5% | 50% | 91% |

What this shows, and what it doesn't:
- Quorum matched the best single agent and contained the weakest one: Nemotron alone committed 4 wrong changes, and Quorum outvoted 3 of them. The fourth is task 74, below. On this run it did **not** beat the best single model, which you cannot pick in advance.
- The one harmful commit (task 74) is an under-specified ticket. Two agents refunded a price difference to the order's original payment method, but the customer's choice of a different card exists only in the benchmark's hidden conversation. On the practice split, the original method is the expected choice in 34 of 34 such cases.
- Authentication failed on 2 tasks (91% accuracy) where the ticket gives only a username and a stale zip code. Nothing was changed for them.
- Nemotron was unavailable on 18% of tasks (free daily quota). Unavailable agents abstain.
- Fixes made after this run (JSON-mode recovery, explicit payment default, partial fulfilment) were derived from failure analysis and checked on practice tasks only. A second held-out run is needed to measure them, so these numbers do not include them.

**Airline results:** no held-out airline run has been completed yet, so no airline numbers are reported. The airline domain is verified by tests (below) and by live tickets.

**Tests** (`pytest`, 35 tests, no API keys needed):

- every one of the 164 τ²-bench ground-truth trajectories (114 retail, 50 airline) replays through our tools and passes all invariants (no false positives);
- airline policy violations that the booking API itself accepts are blocked: cancellation outside the rules, invented compensation, basic economy flight changes, removed or unpaid bags;
- airline authentication (user id plus name cross-check), customer scoping, and a new booking that commits once, takes seats and makes a concurrent duplicate stale;
- fork isolation and diff canonicalization;
- OCC conflicts and idempotent commits;
- quorum outcomes (unanimous, majority with dissent, three-way split), risk tier and injection blocking;
- cross-customer scope blocking and unauthenticated tickets;
- operator approval with fingerprint-checked replay;
- provider quota failover, idempotent submission and benchmark scoring.

The pipeline tests use a scripted model pool, so they verify orchestration rather than model quality.

## Setup

### Local

Requirements: Python 3.11+, Node 20+.

```bash
# backend
cd backend
python -m venv .venv && . .venv/Scripts/activate   # Windows; on macOS/Linux: source .venv/bin/activate
pip install -e ".[dev]"
cp .env.example .env                                # add at least 2 free API keys
pytest -q
uvicorn quorum.api:app --port 8000

# frontend (dev server on :3000 talking to the API on :8000)
cd ../frontend
npm install
NEXT_PUBLIC_API_BASE=http://localhost:8000 npm run dev
# or build the static UI once and let the API serve it at http://localhost:8000
npm run build
```

### Docker

```bash
docker build -t quorum .
docker run -p 8000:8000 --env-file backend/.env quorum
```

### Deploy (free)

1. Create a free Postgres database on [Neon](https://neon.tech) and copy its connection string.
2. On [Render](https://render.com), choose New → Blueprint and select this repository. `render.yaml` defines a free Docker web service.
3. Set `DATABASE_URL`, `OPERATOR_ACCESS_CODE` and the provider keys. `QUORUM_SECRET` is generated.

Free Render instances sleep after inactivity, so the first request takes up to about a minute. Queued tickets resume after a restart.

### Environment variables

See [backend/.env.example](backend/.env.example). The main ones are:

- `GROQ_API_KEY` (gpt-oss and Qwen), `OPENROUTER_API_KEY` (Nemotron); optional `GEMINI_API_KEY` as a fallback. Mistral's API now requires pay-as-you-go billing, so leave `MISTRAL_API_KEY` empty for a zero-cost setup;
- `DATABASE_URL`, `OPERATOR_ACCESS_CODE`, `QUORUM_SECRET`;
- policy: `QUORUM_N`, `QUORUM_K`, `QUORUM_MODE`, `QUORUM_AUTO_COMMIT_LIMIT`.

### Running the benchmark

```bash
cd backend
python -m eval.run_eval --split train --limit 10   # quick check
python -m eval.run_eval --split test               # held-out tasks; resumable
python -m eval.run_eval --domain airline --split test
```

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health`, `/api/domains`, `/api/config?domain=` | providers, domains, policy |
| POST | `/api/tickets` | submit `{text, domain}` (`retail` or `airline`); optional `Idempotency-Key` header |
| GET | `/api/tickets`, `/api/tickets/{id}` | inbox, full ticket with runs, decision and commit |
| GET | `/api/tickets/{id}/events` | Server-Sent Events trace (replays history, then live) |
| POST | `/api/tickets/{id}/decision` | operator: approve fingerprint / reject / override (requires `x-operator-token`) |
| POST | `/api/tickets/{id}/rerun` | operator: re-resolve |
| POST | `/api/auth/login` | exchange the access code for an operator token |
| GET | `/api/entities/{kind}/{id}?domain=` | committed state plus commit history |
| GET | `/api/stats`, `/api/samples`, `/api/precedents`, `/api/eval` | dashboard data |

## Limitations

- Both domains are τ²-bench's simulated store and airline, not live backends. The tool and invariant layers are the integration points for a real system.
- The airline ticket-mode subset is small (12 tasks), because most airline tasks depend on conversation.
- Ticket mode drops the conversational half of τ²-bench. Tickets needing clarification are expected to escalate, not to be answered.
- Agreement across providers reduces but does not remove correlated errors; the invariants are the second line of defence. Free-tier models are weaker than frontier models, and rate limits make full evaluation runs slow.
- The precedent memory is lexical (BM25), not semantic.

## Credits and third-party disclosure

- **[τ²-bench](https://github.com/sierra-research/tau2-bench)** (Sierra Research, MIT licence):
  - the retail and airline databases, tasks, policies and train/test splits in [data/retail/](data/retail/) and [data/airline/](data/airline/), with the licence included;
  - our tools re-implement its retail and airline semantics. Deliberate differences: retail item modification prices each item from its own variant; airline cancellation refuses an already-cancelled reservation; one-stop search zero-pads the next-day date;
  - the resolvers' condensed ticket-mode policies are rewrites of its `policy.md` files.
- **Models,** used through free tiers: Groq (OpenAI gpt-oss-120b, Alibaba Qwen 3.8 27B), OpenRouter (NVIDIA Nemotron 3.5 Super), optionally Google Gemini.
- **Starter template:** the frontend was scaffolded with Vercel's official `create-next-app`. Only its configuration files remain; all pages and components were written for this project.
- **Libraries** (open source):
  - backend: FastAPI, Uvicorn, SQLAlchemy, aiosqlite, asyncpg, httpx, pydantic, python-dotenv, pytest;
  - frontend: Next.js, React, Tailwind CSS, Motion, clsx.
- **Fonts:** Inter and JetBrains Mono (SIL Open Font License), served through `next/font`.
- **Infrastructure:** Docker base images `node:22-alpine` and `python:3.13-slim`, hosted on Render (free tier) with Neon Postgres (free tier).
- **Original work:** all application code, agent and orchestration logic, prompts, tests, the benchmark harness and the UI were written during the hackathon submission window (December 2026).
