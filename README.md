# Quorum

**Consensus-gated autonomy for airline back-office operations.** AI agents resolve customer service tickets end to end: cancellations and refunds, flight and cabin changes, baggage, passenger changes, bookings and compensation. A change is committed to the system of record only when independent agents, running on different model providers in isolated sandboxes, converge on the *same state change* and that change passes deterministic business invariants. When they disagree, the field-level disagreement is shown to a human operator.

Built for the Zyrelyx Global AI Hackathon (December 2026). Everything runs on free model tiers.

---

## The problem

Companies want agents that *do* back-office work instead of drafting replies, but a single agent with write access is unsafe:

- On τ²-bench airline, success on a single attempt is far higher than success across repeated attempts. The same agent, given the same ticket, often does something different ([τ²-bench](https://github.com/sierra-research/tau2-bench)).
- The airline's own policy says the booking API does **not** check the rules ("the agent must make sure the rules apply before calling the API"). Any refund, cabin change or compensation the agent decides on goes straight through.
- Agents report success when the state change is wrong. A plausible transcript doesn't prove a correct effect.
- So teams fall back to human approval of every action, which removes most of the value.

What's missing is a **selective-autonomy** mechanism. The system should commit by itself exactly when it has strong evidence the change is right, and route everything else to a human. That routing should come with a precise reason, not a confidence score.

## The idea

> Compare agents by the **effect** they would have on the world, not by what they say.

Each ticket is resolved by N=3 resolver agents. Each runs a model from a different vendor (by default OpenAI gpt-oss-120b and Alibaba Qwen 3.8 27B on Groq's free tier, and NVIDIA Nemotron 3.5 on OpenRouter's free tier), in its own copy-on-write fork of the database. Each fork produces a **canonical state diff**. Diffs are fingerprinted (SHA-256 of sorted, normalized JSON), so two agents that took different routes to the same end state agree. A deterministic **arbiter** then:

1. Clusters the forks by fingerprint and applies the quorum rule (k-of-n, majority or unanimous).
2. Runs **net-effect invariants** on the winning diff:
   - customer scope and immutable fields;
   - cancellation eligibility (within 24 h, airline-cancelled, business cabin, or insured) and refunds to the original payment methods;
   - flight-change rules (no basic economy changes, no cabin change after a segment flew, same origin, destination and trip type);
   - baggage (free allowance per membership tier and cabin, bags never removed, extra bags paid);
   - booking payment rules and seat inventory;
   - compensation only for eligible members or cabins with a cancelled or delayed flight, at the policy amount;
   - money conservation (every balance moves exactly by its ledger).

   This catches a wrong change that every agent agrees on (correlated error): an out-of-policy cancellation or an invented compensation claim is blocked even if all three agents fall for it.
3. Applies a **risk tier**. Consensus on a change that moves more money than `QUORUM_AUTO_COMMIT_LIMIT` still requires a human.
4. Commits with **serializable optimistic concurrency** (read-set and write-set versions re-validated in one transaction, ticket id as idempotency key), or escalates with a **field-level divergence report** such as "agent A moves the customer to HAT041, agents B and C to HAT213".

### Using it

The app has two separate dashboards, each behind its own login. Anyone can create a traveller account with the email on their bookings; a staff account can only be created with the airline's staff code. "Remember me" keeps you signed in on that device for 30 days; otherwise the session ends after 12 hours or when the browser closes.

**Travellers** log in to *My trips* and see their bookings as boarding passes, with live flight status, bags, insurance and payments. They tap what they need (cancel, change flights, add bags, change cabin, delayed or cancelled flight, or anything else in their own words) and follow the request on a tracker that explains each step in plain language. The result says exactly what changed and where the money went, for example "Refund of $1,574 to your gift card". If a specialist has to look at it, the tracker says why, and nothing on the booking changes until then. In our live tests, an added bag was confirmed in 12 seconds and an out-of-policy cancellation was explained and refused in 14 seconds.

**Airline staff** log in to *Requests*: the queue, with the ones waiting for a decision first. Each request shows what the customer asked, what each assistant suggested in plain words, which airline rules passed, and what was sent to the customer. Staff approve one of the options, decline, or approve a rule-breaking change only with a written reason. They can also log a request on a customer's behalf (by email or customer ID) for phone and email contacts. *Lookup* finds any customer, booking or flight and shows trips, wallet, requests, seats and prices, and a plain-language history of every change with who made it. Customers can never open another customer's bookings or requests.

**Demo accounts** (seeded at startup): travellers `isabella.muller7926@example.com`, `sophia.taylor4639@example.com`, `aarav.garcia6639@example.com`, `omar.davis7857@example.com`, `amelia.sanchez3631@example.com`, `aarav.ahmed6812@example.com`, `anya.garcia8816@example.com`, `sophia.silva5929@example.com`, `omar.rossi5980@example.com`, `ethan.martin2913@example.com` (password `Travel2026`); staff `priya.nair@quorumair.com`, `daniel.okafor@quorumair.com`, `lena.fischer@quorumair.com` (password `Staff2026`). The staff code is not published here; judges receive it with the submission.

**Early decision.** With a 2-of-3 majority, once two agents produce the same change, the third cannot alter the outcome, so it is stopped and the request is decided immediately. This roughly halves waiting time when one free model is slow. Unanimous mode always waits for every agent.

Operator approval is not a rubber stamp. The approved plan is re-executed against current state, and committed only if it reproduces the exact fingerprint the operator saw.

## Why airline operations

Airline service is a hard case for autonomous agents. The rules are many and interact (membership tier × cabin × insurance × flown segments × booking age), mistakes cost real money, and customers routinely push for things the policy forbids. Every rule the API leaves unchecked is a deterministic check on the complete before/after state of every proposed change in Quorum ([backend/quorum/domain/airline/invariants.py](backend/quorum/domain/airline/invariants.py)). Resolvers also receive the policy facts precomputed from the database (whether a booking is within 24 h, which segments have flown, were cancelled or are delayed, each reservation's free-bag allowance) instead of deriving them from dates.

One judgment stays with the agents: whether a cancellation reason is covered by insurance (health or weather). The invariant accepts an insured cancellation; quorum agreement decides it.

The engine itself (intake, forks, resolvers, arbiter, commit, operator replay) knows nothing about airlines. The airline is a **domain** that plugs in its tools, invariants, authentication, context builder and ticket policy ([backend/quorum/domain/base.py](backend/quorum/domain/base.py)), so another back office can be added without touching the engine.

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
| Tools | [airline/tools.py](backend/quorum/domain/airline/tools.py): every call bound to the authenticated customer (`ScopeError`); bookings create entities inside the fork |
| Invariants | [airline/invariants.py](backend/quorum/domain/airline/invariants.py): 8 deterministic policy checks |
| Agents | [backend/quorum/agents.py](backend/quorum/agents.py): intake and plan-and-execute resolver, structured JSON outputs validated with pydantic plus one repair round |
| Arbiter | [backend/quorum/arbiter.py](backend/quorum/arbiter.py) |
| Orchestration | [backend/quorum/orchestrator.py](backend/quorum/orchestrator.py): worker pool, parallel resolvers, provider failover, stale-commit retry, crash recovery, operator decisions, event bus |
| Model access | [backend/quorum/llm.py](backend/quorum/llm.py): one OpenAI-compatible client for all free providers; pacing, 429/quota parking, exponential backoff with jitter, distinct-provider assignment |
| Persistence | [backend/quorum/db.py](backend/quorum/db.py): SQLAlchemy Core async; SQLite locally, Postgres in production; entities, tickets, runs, events, commits, precedents |
| Memory | [backend/quorum/memory.py](backend/quorum/memory.py): BM25 precedent store per workspace |
| API | [backend/quorum/api.py](backend/quorum/api.py): FastAPI, SSE event stream, accounts with signed sessions and role checks, per-IP rate limits; serves the UI |
| Traveller view | [backend/quorum/domain/airline/traveller.py](backend/quorum/domain/airline/traveller.py): trips, flight status, bags and payments in plain terms (read-only) |
| UI | [frontend/](frontend/): Next.js static export, Tailwind, Motion, CSS 3D (no WebGL). Traveller app (trips, request flow, live tracker) and staff console (agent lanes, a boarding pass stamped with each verdict, diff tables, divergence review, records) |

**Why multiple agents?** Agreement is evidence only when errors are independent. One model sampled three times shares its blind spots, so the resolvers use different vendors' models, isolated forks, and no shared scratchpad. The multi-agent structure *is* the verification mechanism; it is not there for decoration.

**Why so few LLM calls?** Free tiers allow roughly 1 request/second and a few hundred to a thousand requests per day. A ticket costs about 4–7 calls in total. Authentication, context building, diffing, voting, invariants and commits are all deterministic code.

### Reliability and security

- **Crash safety.** Nothing is committed before the arbiter decides. Interrupted tickets are re-queued on startup. Commits are exactly-once per ticket.
- **Concurrency.** Two tickets touching the same reservation cannot both commit against stale reads. The loser gets `StaleStateError` and is re-resolved on fresh state. A new booking is an insert at version 0, so two identical bookings staged at once cannot both commit, and a flight whose status changed after the invariants read it makes the commit stale.
- **Provider failure.** Rate limits and timeouts trigger backoff. Exhausted daily quotas park the provider, and a resolver fails over to another one. If no provider is available, the ticket waits (`waiting_quota`) instead of failing.
- **Prompt injection.** Ticket text is delimited as data, and heuristic patterns plus the intake agent flag manipulation. A flagged ticket can never auto-commit, and scoped tools make cross-customer actions impossible regardless of the prompt.
- **Least privilege.** Read tools are allowed only during lookups and write tools only inside plans. Unknown tools and malformed arguments are rejected before execution.
- **Audit.** Every step is a persisted event. Commits record the actor (`quorum` or the operator name), versions and ticket.

## Evaluation

**Benchmark.** τ²-bench (Sierra Research, MIT licence) in *ticket mode*. Each task's customer information and request are sent verbatim as an asynchronous ticket, with no conversation. Tasks whose outcome depends on dialogue ("if the agent asks…") are excluded by a documented regex ([backend/quorum/benchmark.py](backend/quorum/benchmark.py)) before any model runs. Ground truth is the task's expected write actions replayed through our own tools, and a resolution is correct iff its fingerprint equals the ground-truth fingerprint.

Airline tasks keep essential facts (which card, which flight) in their instructions, so the ticket includes them, and every task with a conditional in them is excluded. 12 of 50 tasks remain (6 train / 6 test); half of them expect a refusal (no change), which tests whether a false or out-of-policy request gets through.

**Metrics** (single-agent baselines and Quorum are scored on the *same* resolver runs):

- correct / harmful (committed a wrong change) / deferred to a human;
- precision when autonomous;
- authentication accuracy;
- LLM calls, tokens and latency per ticket.

**Results:** no held-out airline run has been completed yet, so no numbers are reported here. Raw records of every run go to [backend/eval/results/](backend/eval/results/). The policy layer is verified by tests (below) and by live tickets.

**Tests** (`pytest`, 43 tests, no API keys needed):

- every one of the 50 τ²-bench airline ground-truth trajectories replays through our tools and passes all invariants (no false positives);
- airline policy violations that the booking API itself accepts are blocked: cancellation outside the rules, invented compensation, basic economy flight changes, removed or unpaid bags;
- airline authentication (user id plus name cross-check), customer scoping, and a new booking that commits once, takes seats and makes a concurrent duplicate stale;
- fork isolation and diff canonicalization;
- OCC conflicts and idempotent commits;
- quorum outcomes (unanimous, majority with dissent, three-way split), risk tier and injection blocking;
- cross-customer scope blocking and unauthenticated tickets;
- operator approval with fingerprint-checked replay;
- accounts: salted password hashes, signed sessions that can't be forged or outlive their expiry, wrong staff code refused, each role locked to its own dashboard, customers limited to their own bookings and requests;
- provider quota failover, idempotent submission and benchmark scoring;
- early decision: a slow third agent is stopped once two agree, and is waited for when the first two disagree.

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
3. Set `DATABASE_URL` and the provider keys. `QUORUM_SECRET` is generated. Optionally set `STAFF_SIGNUP_CODE` to replace the built-in staff code.

Free Render instances sleep after inactivity, so the first request takes up to about a minute. Queued tickets resume after a restart.

### Environment variables

See [backend/.env.example](backend/.env.example). The main ones are:

- `GROQ_API_KEY` (gpt-oss and Qwen), `OPENROUTER_API_KEY` (Nemotron); optional `GEMINI_API_KEY` as a fallback. Mistral's API now requires pay-as-you-go billing, so leave `MISTRAL_API_KEY` empty for a zero-cost setup;
- `DATABASE_URL`, `QUORUM_SECRET` (signs sessions), `STAFF_SIGNUP_CODE` (optional; replaces the built-in staff code);
- policy: `QUORUM_N`, `QUORUM_K`, `QUORUM_MODE`, `QUORUM_AUTO_COMMIT_LIMIT`, `QUORUM_EARLY_DECIDE`.

### Running the benchmark

```bash
cd backend
python -m eval.run_eval --split train --limit 10   # quick check
python -m eval.run_eval --split test               # held-out tasks; resumable
```

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health`, `/api/domains`, `/api/config?domain=` | providers, domains, policy |
| POST | `/api/auth/signup`, `/api/auth/login` | create an account or log in (`role`, `email`, `password`, `remember`; staff signup needs `staff_code`) |
| GET | `/api/auth/me`, `/api/me/trips`, `/api/me/requests` | the signed-in traveller's account, trips and requests |
| POST | `/api/tickets` | traveller: a request about their own trips; staff: on behalf of `customer_id` (ID or email). Optional `Idempotency-Key` header |
| GET | `/api/tickets`, `/api/tickets/{id}` | inbox, full ticket with runs, decision and commit |
| GET | `/api/tickets/{id}/events` | Server-Sent Events trace (replays history, then live) |
| POST | `/api/tickets/{id}/decision` | staff: approve fingerprint / reject / override |
| POST | `/api/tickets/{id}/rerun` | staff: re-resolve |
| GET | `/api/entities/{kind}/{id}?domain=` | staff: committed state plus commit history; a traveller may read only their own reservation |
| GET | `/api/travellers/{user_id}` | staff: a customer's trips, flight status, bags and payments |
| GET | `/api/stats`, `/api/samples`, `/api/precedents`, `/api/eval` | staff data |

## Limitations

- The airline is τ²-bench's simulated airline, not a live reservation system. The tool and invariant layers are the integration points for a real system.
- The ticket-mode subset is small (12 tasks), because most airline tasks depend on conversation.
- Ticket mode drops the conversational half of τ²-bench. Tickets needing clarification are expected to escalate, not to be answered.
- Agreement across providers reduces but does not remove correlated errors; the invariants are the second line of defence. Free-tier models are weaker than frontier models, and rate limits make full evaluation runs slow.
- The precedent memory is lexical (BM25), not semantic.

## Credits and third-party disclosure

- **[τ²-bench](https://github.com/sierra-research/tau2-bench)** (Sierra Research, MIT licence):
  - the airline database, tasks, policy and train/test split in [data/airline/](data/airline/), with the licence included;
  - our tools re-implement its airline semantics. Deliberate differences: cancellation refuses an already-cancelled reservation; one-stop search zero-pads the next-day date;
  - the resolvers' condensed ticket-mode policy is a rewrite of its `policy.md`.
- **Models,** used through free tiers: Groq (OpenAI gpt-oss-120b, Alibaba Qwen 3.8 27B), OpenRouter (NVIDIA Nemotron 3.5 Super), optionally Google Gemini.
- **Starter template:** the frontend was scaffolded with Vercel's official `create-next-app`. Only its configuration files remain; all pages and components were written for this project.
- **Libraries** (open source):
  - backend: FastAPI, Uvicorn, SQLAlchemy, aiosqlite, asyncpg, httpx, pydantic, python-dotenv, pytest;
  - frontend: Next.js, React, Tailwind CSS, Motion, clsx.
- **Fonts:** Inter and JetBrains Mono (SIL Open Font License), served through `next/font`.
- **Infrastructure:** Docker base images `node:22-alpine` and `python:3.13-slim`, hosted on Render (free tier) with Neon Postgres (free tier).
- **Original work:** all application code, agent and orchestration logic, prompts, tests, the benchmark harness and the UI were written during the hackathon submission window (December 2026).
