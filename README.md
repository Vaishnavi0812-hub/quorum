# Quorum

Consensus-gated autonomous operations for airline customer service.

Quorum resolves airline service requests end to end: cancellations and refunds, flight and cabin changes, baggage, passenger changes and compensation. Three AI agents, each running a model from a different provider, work on the request independently in isolated copies of the booking data. A change is applied only when the agents produce the same change and that change passes the airline's rules. Otherwise the request goes to a staff member, who sees exactly where the agents disagree.

Live demo: https://quorum-ohgu.onrender.com (free tier; the first load after a quiet period can take up to a minute).

## Problem

Airline booking systems do not enforce their own policy; the agent must check the rules before calling the API. A single AI agent with write access is therefore unsafe: it can issue a refund the rules forbid, accept an invented compensation claim, or behave differently on the same request when run twice. Requiring a human to approve every action removes most of the value of automation.

## Approach

1. **Intake.** One model call reads the request, identifies the customer and flags manipulation attempts.
2. **Independent resolution.** Three resolver agents on different providers plan and execute tool calls, each in its own copy-on-write fork of the data.
3. **Agreement on effects.** Each fork yields a canonical state diff, fingerprinted with SHA-256. Agents that reach the same end state by different routes agree.
4. **Deterministic checks.** The winning change must pass eight airline rules (cancellation eligibility, flight-change rules, baggage allowance, booking and payment rules, compensation eligibility, refunds to the original payment method, money conservation, customer scope). This blocks errors that all agents share.
5. **Commit or escalate.** The change is committed with serializable optimistic concurrency and exactly-once semantics, or sent to staff with the field-level disagreement. Large amounts always need staff approval. A staff approval is replayed against current data and committed only if it reproduces the change the staff member saw.

With a 2-of-3 majority, the third agent is stopped once two agree, which cuts waiting time when one provider is slow.

## Using the app

- **Travellers** sign in with the email on their bookings. They see their trips, choose what they need (cancel, change flights, add bags, change cabin, report a delay, or write their own request) and follow a live tracker to a plain-language result. In live tests an added bag was confirmed in 12 seconds and an out-of-policy cancellation was refused with an explanation in 14 seconds.
- **Airline staff** sign in with the shared staff password (`STAFF_PASSWORD`). They see the request queue, each agent's suggestion, the rules checked and the message sent to the customer, and they approve, decline or log requests for customers. Lookup shows any customer, booking or flight with a readable change history.

Demo travellers are listed on the sign-in page. The staff password is provided with the submission.

## Architecture

| Component | Location |
|---|---|
| Orchestration: worker pool, parallel resolvers, failover, retries, crash recovery | `backend/quorum/orchestrator.py` |
| Agents: intake and plan-and-execute resolver with validated JSON output | `backend/quorum/agents.py` |
| Forks, canonical diffs, fingerprints | `backend/quorum/store.py` |
| Arbiter: quorum, rules, risk tier | `backend/quorum/arbiter.py` |
| Airline tools, rules and customer view | `backend/quorum/domain/airline/` |
| Model access: one client for all free providers, rate-limit handling | `backend/quorum/llm.py` |
| Persistence: SQLite locally, Postgres in production | `backend/quorum/db.py` |
| API: FastAPI, live event stream, signed sessions, rate limits | `backend/quorum/api.py` |
| Web app: Next.js static export | `frontend/` |

The engine is domain-independent; the airline plugs in through `backend/quorum/domain/base.py`.

**Reliability and security.** Nothing is committed before the arbiter decides, and interrupted requests resume after a restart. Concurrent requests on the same booking cannot both commit against stale data. Exhausted provider quotas trigger failover, or the request waits instead of failing. Request text is treated as data, and flagged requests never commit automatically. Every tool call is scoped to the authenticated customer. Every step is stored as an event for audit.

## Evaluation

Benchmark: the airline domain of [tau2-bench](https://github.com/sierra-research/tau2-bench) in ticket mode. Each task's request is sent as one asynchronous ticket, and a result is correct only if its state change exactly matches the task's expected change. Tasks that depend on conversation are excluded, leaving 12 of 50 (6 development, 6 held-out); half of them expect a refusal.

Results on the 6 held-out tasks (run on 31 December 2026, free-tier models). Single-agent rows apply whatever that one agent proposed; Quorum rows are computed from the same runs.

| Policy | Correct | Wrong change committed | Sent to staff |
|---|---:|---:|---:|
| gpt-oss-120b alone | 5 | 0 | 1 |
| Nemotron 3.5 Super alone | 6 | 0 | 0 |
| Qwen 3.8 27B alone | 2 | 2 | 2 |
| Quorum, 2 of 3 majority | 5 | 0 | 1 |
| Quorum, unanimous | 3 | 0 | 3 |

Quorum committed no wrong change: the two harmful changes Qwen proposed were outvoted, and the one task the agents could not agree on went to staff. On the held-out tasks, every automatic decision Quorum made was correct. The best single model scored higher on this small set, but which model is best is not known in advance, and a single agent gives no signal when it is wrong. Customer identification was correct on every task. A request averaged 6.2 model calls and 67 seconds. On the 6 development tasks Quorum (majority) scored 5 correct, 0 wrong, 1 sent to staff.

With 6 held-out tasks these numbers show behaviour, not statistically strong rates.

Raw per-task records are in `backend/eval/results/`.

Tests: 41 automated tests (`pytest`, no API keys needed). They cover replaying all 50 benchmark ground-truth solutions through the tools and rules, blocking policy violations the booking API accepts, concurrency and idempotency, quorum outcomes, staff approval replay, sign-in and access control, and provider failover.

## Setup

Requirements: Python 3.11+, Node 20+, and free API keys for at least two of Groq, OpenRouter and Google Gemini.

```bash
cd backend
python -m venv .venv
.venv/Scripts/activate            # macOS/Linux: source .venv/bin/activate
pip install -e ".[dev]"
cp .env.example .env              # add API keys and STAFF_PASSWORD
pytest -q

cd ../frontend
npm install
npm run build                     # the API serves the built app

cd ../backend
uvicorn quorum.api:app --port 8000   # open http://localhost:8000
```

Docker: `docker build -t quorum . && docker run -p 8000:8000 --env-file backend/.env quorum`

Deployment: `render.yaml` defines a free Render web service. Set `DATABASE_URL` (Postgres, for example Neon), `STAFF_PASSWORD` and the provider keys.

Benchmark: `cd backend && python -m eval.run_eval --split test`

## Limitations

- The airline is tau2-bench's simulated airline, not a live reservation system.
- The ticket-mode benchmark subset is small (12 tasks).
- Free-tier models are weaker than frontier models, and rate limits make evaluation slow.
- Traveller sign-in by email suits a demo; production would add a one-time code.

## Credits

- tau2-bench (Sierra Research, MIT licence): airline database, tasks and policy, in `data/airline/` with its licence.
- Models through free tiers: Groq (gpt-oss-120b, Qwen), OpenRouter (Nemotron), Google Gemini.
- Libraries: FastAPI, Uvicorn, SQLAlchemy, aiosqlite, asyncpg, httpx, pydantic, python-dotenv, pytest, Next.js, React, Tailwind CSS, Motion, clsx. Fonts: Inter, JetBrains Mono (SIL OFL).
- The frontend was started from `create-next-app`. All application code, agent logic, prompts and tests were written during the hackathon window (December 2026).
