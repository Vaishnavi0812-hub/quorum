r"""Ticket lifecycle orchestration.

queued -> running -> committed | no_change | needs_review -> (operator) committed | rejected
                  \-> waiting_quota (all free model quotas exhausted; resumed automatically)
                  \-> failed

Reliability properties:
* **Crash safety by construction**: resolvers only ever write to private forks,
  so a crash before the commit leaves no partial effects. On startup every
  non-terminal ticket is simply re-queued.
* **Exactly-once commit**: the ticket id is the commit's idempotency key.
* **Serializable commits**: a stale read set aborts the commit (StaleStateError).
  The ticket is re-resolved against fresh state, at most ``max_attempts`` times.
* **Provider failover**: a resolver whose provider runs out of quota mid-ticket
  is re-run once on another available provider.
* **Deterministic operator path**: an operator approves a *fingerprint*, not
  a model output. The stored plan is re-executed on current state and committed
  only if it reproduces exactly the approved fingerprint.
* **Observability**: every step is an event (persisted, streamed over SSE)
  carrying timings, token usage and tool results.
"""

from __future__ import annotations

import asyncio
from collections import Counter
import os
import time
from collections import defaultdict
from typing import Any

import sqlalchemy as sa

from quorum.agents import AuthResult, IntakeResult, ResolverOutcome, run_intake, run_resolver
from quorum.arbiter import QuorumPolicy, decide
from quorum.db import (Database, SqlRepository, StaleStateError, commits, dumps, events, loads, new_id, runs,
                       tickets)
from quorum.domain.base import Domain
from quorum.domain.toolkit import ScopeError, ToolError
from quorum.llm import LLMError, LLMPool, NoProviderAvailable, QuotaExhausted, Usage
from quorum.memory import PrecedentMemory
from quorum.store import EntityNotFound, Fork

TERMINAL = {"committed", "no_change", "needs_review", "rejected", "failed"}


class EventBus:
    def __init__(self, db: Database):
        self.db = db
        self.subscribers: dict[str, set[asyncio.Queue]] = defaultdict(set)

    async def publish(self, ticket_id: str, type_: str, payload: Any = None) -> None:
        ts = time.time()
        async with self.db.engine.begin() as conn:
            res = await conn.execute(events.insert().values(ticket_id=ticket_id, ts=ts, type=type_,
                                                            payload=dumps(payload)))
            seq = res.inserted_primary_key[0]
        msg = {"seq": seq, "ticket_id": ticket_id, "ts": ts, "type": type_, "payload": payload}
        for key in (ticket_id, "*"):
            for q in list(self.subscribers[key]):
                q.put_nowait(msg)

    def subscribe(self, key: str) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=1000)
        self.subscribers[key].add(q)
        return q

    def unsubscribe(self, key: str, q: asyncio.Queue) -> None:
        self.subscribers[key].discard(q)


class Engine:
    def __init__(self, db: Database, pool: LLMPool, domain: Domain, workspace: str = "demo",
                 policy: QuorumPolicy | None = None, n_resolvers: int = 3,
                 slots: asyncio.Semaphore | None = None, early_decide: bool | None = None):
        self.db, self.pool, self.domain, self.workspace = db, pool, domain, workspace
        # Stop waiting for the remaining agents once no possible vote can change the majority.
        self.early_decide = (os.environ.get("QUORUM_EARLY_DECIDE", "1") != "0") if early_decide is None else early_decide
        self.repo = SqlRepository(db, workspace)
        self.policy = policy or QuorumPolicy()
        self.n = n_resolvers
        self.bus = EventBus(db)
        self.memory = PrecedentMemory(db, workspace)
        self.queue: asyncio.Queue[str] = asyncio.Queue()
        self.concurrency = int(os.environ.get("QUORUM_MAX_CONCURRENT_TICKETS", 2))
        # Shared across the engines of all domains: free model quotas are global, not per domain.
        self.slots = slots or asyncio.Semaphore(self.concurrency)
        self.max_attempts = 2
        self.index: dict = {}
        self._workers: list[asyncio.Task] = []
        self._live_forks: dict[str, dict[str, Fork]] = {}

    # ------------------------------------------------------------ lifecycle
    async def start(self) -> None:
        self.index = await self.domain.build_index(self.repo)
        async with self.db.engine.connect() as conn:
            pending = (await conn.execute(sa.select(tickets.c.id).where(
                tickets.c.workspace == self.workspace, tickets.c.status.notin_(TERMINAL))
                .order_by(tickets.c.created_at))).scalars().all()
        for tid in pending:  # crash recovery: nothing was committed, so re-run safely
            await self.queue.put(tid)
        self._workers = [asyncio.create_task(self._worker()) for _ in range(self.concurrency)]

    async def stop(self) -> None:
        for w in self._workers:
            w.cancel()

    async def _worker(self) -> None:
        while True:
            tid = await self.queue.get()
            try:
                async with self.slots:
                    await self.process(tid)
            except Exception as exc:  # last-resort guard: never kill the worker
                await self._set(tid, status="failed", error=f"internal error: {exc!r}")
                await self.bus.publish(tid, "ticket.failed", {"error": repr(exc)})
            finally:
                self.queue.task_done()

    # ------------------------------------------------------------ data helpers
    async def _set(self, tid: str, **values) -> None:
        values["updated_at"] = time.time()
        async with self.db.engine.begin() as conn:
            await conn.execute(tickets.update().where(tickets.c.id == tid).values(**values))

    async def get_ticket(self, tid: str) -> dict | None:
        async with self.db.engine.connect() as conn:
            t = (await conn.execute(sa.select(tickets).where(tickets.c.id == tid,
                                                             tickets.c.workspace == self.workspace))).mappings().first()
            if not t:
                return None
            r = (await conn.execute(sa.select(runs).where(runs.c.ticket_id == tid).order_by(runs.c.created_at, runs.c.slot))).mappings().all()
            c = (await conn.execute(sa.select(commits).where(commits.c.ticket_id == tid))).mappings().first()
        out = dict(t)
        for k in ("intake", "decision"):
            out[k] = loads(out[k])
        out["runs"] = [{**dict(x), **{k: loads(x[k]) for k in ("diff", "plan", "trace", "invariants")}} for x in r]
        out["commit"] = ({**dict(c), "diff": loads(c["diff"]), "versions": loads(c["versions"])} if c else None)
        return out

    async def submit(self, text: str, idempotency_key: str | None = None, channel: str = "web",
                     user_id: str | None = None) -> tuple[str, bool]:
        """Queue a ticket. `user_id` binds it to a signed-in customer: the request can then only act for them."""
        async with self.db.engine.begin() as conn:
            if idempotency_key:
                existing = (await conn.execute(sa.select(tickets.c.id).where(
                    tickets.c.workspace == self.workspace,
                    tickets.c.idempotency_key == idempotency_key))).scalar_one_or_none()
                if existing:
                    return existing, False
            tid = new_id("tkt")
            now = time.time()
            await conn.execute(tickets.insert().values(
                id=tid, workspace=self.workspace, idempotency_key=idempotency_key, text=text, channel=channel,
                status="queued", attempts=0, created_at=now, updated_at=now, user_id=user_id))
        await self.bus.publish(tid, "ticket.queued", {"channel": channel})
        await self.queue.put(tid)
        return tid, True

    # ------------------------------------------------------------ pipeline
    async def process(self, tid: str) -> None:
        t = await self.get_ticket(tid)
        if not t or t["status"] in TERMINAL:
            return
        attempts = (t["attempts"] or 0) + 1
        await self._set(tid, status="running", attempts=attempts, error=None)
        await self.bus.publish(tid, "ticket.started", {"attempt": attempts})
        try:
            await self._pipeline(tid, t["text"], attempts, bound=t.get("user_id") if t.get("channel") in ("account", "staff") else None)
        except NoProviderAvailable as exc:
            await self._set(tid, status="waiting_quota", error=str(exc))
            await self.bus.publish(tid, "ticket.waiting_quota", {"error": str(exc)})
            asyncio.get_running_loop().call_later(float(os.environ.get("QUORUM_QUOTA_RETRY_S", 900)),
                                                  self.queue.put_nowait, tid)

    async def _intake(self, tid: str, text: str) -> tuple[IntakeResult, dict]:
        last: Exception | None = None
        for provider in self.pool.assign(len(self.pool.configured) or 1):
            try:
                intake, usage, meta = await run_intake(self.pool, provider, text, self.domain)
                return intake, {**meta, "tokens_in": usage.tokens_in, "tokens_out": usage.tokens_out,
                                "latency_ms": usage.latency_ms}
            except LLMError as exc:
                last = exc
                await self.bus.publish(tid, "intake.provider_failed", {"provider": provider, "error": str(exc)[:300]})
                if not self.pool.available():
                    raise NoProviderAvailable(str(exc))
        raise NoProviderAvailable(f"intake failed on every provider: {last}")

    async def _pipeline(self, tid: str, text: str, attempt: int, bound: str | None = None) -> None:
        await self.bus.publish(tid, "intake.started", None)
        intake, meta = await self._intake(tid, text)
        await self._set(tid, intake=dumps(intake.model_dump() | {"meta": meta}))
        await self.bus.publish(tid, "intake.done", intake.model_dump() | {"provider": meta["provider"]})

        if bound:
            # The customer is already authenticated by their account sign-in. A request that names
            # someone else is never acted on automatically.
            named = (intake.user_id or "").strip().lower()
            if named and named != bound:
                auth = AuthResult(None, "account", "the request names a different customer than the signed-in account")
            else:
                auth = AuthResult(bound, "account", "signed-in customer account")
        else:
            auth = await self.domain.authenticate(self.repo, intake)
        await self.bus.publish(tid, "auth.done", auth.__dict__)
        if not auth.user_id:
            decision = {"outcome": "escalate", "reason": f"authentication failed: {auth.detail}", "clusters": [],
                        "abstained": [], "divergence": [], "winner": None}
            await self._set(tid, status="needs_review", decision=dumps(decision))
            await self.bus.publish(tid, "ticket.needs_review", decision)
            return
        await self._set(tid, user_id=auth.user_id)

        query = intake.summary + " " + " ".join(intake.requests)
        precedents = await self.memory.search(query)
        if precedents:
            await self.bus.publish(tid, "memory.recalled", precedents)

        providers = self.pool.assign(self.n)
        await self.bus.publish(tid, "resolvers.assigned", {
            "providers": providers, "diversity": len(set(providers)),
            "models": [self.pool.states[p].config.model for p in providers]})

        async def on_step(slot: int, step) -> None:
            await self.bus.publish(tid, "resolver.step", {"slot": slot, **step.as_dict()})

        async def one(slot: int, provider: str) -> ResolverOutcome:
            kwargs = dict(slot=slot, pool=self.pool, repo=self.repo, domain=self.domain, user_id=auth.user_id,
                          ticket=text, intake=intake, index=self.index, precedents=precedents, on_step=on_step)
            outcome = await run_resolver(provider=provider, **kwargs)
            if outcome.status == "failed" and outcome.error and outcome.error.startswith(("quota", "rate", "transient")):
                spare = [p for p in self.pool.available() if p != provider]
                if spare:
                    await self.bus.publish(tid, "resolver.failover", {"slot": slot, "from": provider, "to": spare[0]})
                    outcome = await run_resolver(provider=spare[0], **kwargs)
            await self.bus.publish(tid, "resolver.done", {
                "slot": slot, "provider": outcome.provider, "status": outcome.status,
                "fingerprint": outcome.fingerprint, "error": outcome.error,
                "tokens_in": outcome.usage.tokens_in, "tokens_out": outcome.usage.tokens_out})
            return outcome

        outcomes = await self._run_resolvers(tid, providers, one)
        await self._store_runs(tid, outcomes, auth.user_id)

        decision = decide(outcomes, auth.user_id, self.policy, self.domain)
        if intake.suspicious and decision["outcome"] == "commit":
            decision["outcome"] = "approval_required"
            decision["reason"] = f"consensus reached, but the ticket looks manipulative ({intake.suspicion_reason}); human approval required"
        usage = Usage()
        for o in outcomes:
            usage.add(o.usage)
        decision["usage"] = {"tokens_in": usage.tokens_in + meta.get("tokens_in", 0),
                             "tokens_out": usage.tokens_out + meta.get("tokens_out", 0),
                             "llm_calls": usage.calls + 1}
        await self.bus.publish(tid, "arbiter.decided", decision)

        winner = next((o for o in outcomes if o.slot == decision.get("winner_slot")), None)
        reply = winner.reply if winner else None
        if decision["outcome"] == "commit" and winner:
            try:
                res = await self.db.commit_write_set(self.workspace, tid, winner.fork.touched_versions(),
                                                     winner.fork.write_set(), decision["winner"], winner.diff(),
                                                     actor="quorum")
            except StaleStateError as exc:
                await self.bus.publish(tid, "commit.stale", {"error": str(exc)})
                if attempt < self.max_attempts:
                    await self._set(tid, status="queued")
                    await self.queue.put(tid)
                    return
                decision.update(outcome="escalate", reason=f"state kept changing underneath the ticket: {exc}")
            else:
                decision["commit"] = res
                await self._set(tid, status="committed", decision=dumps(decision), reply=reply)
                await self.bus.publish(tid, "commit.done", res)
                return
        if decision["outcome"] == "no_action":
            await self._set(tid, status="no_change", decision=dumps(decision), reply=reply)
            await self.bus.publish(tid, "ticket.no_change", {"reply": reply})
            return
        await self._set(tid, status="needs_review", decision=dumps(decision), reply=reply)
        await self.bus.publish(tid, "ticket.needs_review", {"outcome": decision["outcome"], "reason": decision["reason"]})

    def _quorum_locked(self, done: list[ResolverOutcome], remaining: int) -> bool:
        """True when the leading resolution has a quorum that the agents still running cannot overturn."""
        if self.policy.mode == "unanimous" or remaining == 0:
            return False
        counts = sorted(Counter(o.fingerprint for o in done if o.fingerprint).values(), reverse=True)
        if not counts:
            return False
        top, second = counts[0], (counts[1] if len(counts) > 1 else 0)
        return top >= self.policy.k and top > second + remaining

    async def _run_resolvers(self, tid: str, providers: list[str], one) -> list[ResolverOutcome]:
        tasks = {asyncio.create_task(one(i, p)): i for i, p in enumerate(providers)}
        done: dict[int, ResolverOutcome] = {}
        pending = set(tasks)
        try:
            while pending:
                finished, pending = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
                for t in finished:
                    o = t.result()
                    done[o.slot] = o
                if pending and self.early_decide and self._quorum_locked(list(done.values()), len(pending)):
                    for t in pending:
                        t.cancel()
                    await asyncio.gather(*pending, return_exceptions=True)
                    for t in pending:
                        slot = tasks[t]
                        provider = providers[slot]
                        done[slot] = ResolverOutcome(slot=slot, provider=provider,
                                                     model=self.pool.states[provider].config.model,
                                                     status="skipped", rationale="not needed: a majority had already agreed")
                        await self.bus.publish(tid, "resolver.done", {
                            "slot": slot, "provider": provider, "status": "skipped", "fingerprint": None,
                            "error": None, "tokens_in": 0, "tokens_out": 0})
                    await self.bus.publish(tid, "quorum.early", {"skipped": sorted(tasks[t] for t in pending)})
                    pending = set()
        finally:
            for t in pending:
                t.cancel()
        return [done[i] for i in range(len(providers))]

    async def _store_runs(self, tid: str, outcomes: list[ResolverOutcome], user_id: str) -> None:
        now = time.time()
        rows = []
        for o in outcomes:
            rows.append({
                "id": new_id("run"), "ticket_id": tid, "slot": o.slot, "provider": o.provider, "model": o.model,
                "status": o.status, "fingerprint": o.fingerprint, "diff": dumps(o.diff()), "plan": dumps(o.plan),
                "reply": o.reply, "rationale": (o.rationale or o.error or "")[:4000],
                "trace": dumps([s.as_dict() for s in o.trace]),
                "invariants": dumps(self.domain.check_all(o.fork, user_id) if o.fork and o.status == "plan" else []),
                "tokens_in": o.usage.tokens_in, "tokens_out": o.usage.tokens_out, "llm_calls": o.usage.calls,
                "latency_ms": o.usage.latency_ms, "created_at": now})
        async with self.db.engine.begin() as conn:
            await conn.execute(runs.delete().where(runs.c.ticket_id == tid))
            await conn.execute(runs.insert(), rows)

    # ------------------------------------------------------------ operator decisions
    async def operator_decide(self, tid: str, choice: str, note: str, actor: str, override: bool = False) -> dict:
        t = await self.get_ticket(tid)
        if not t:
            raise LookupError("ticket not found")
        if t["status"] != "needs_review":
            raise ValueError(f"ticket is {t['status']}, not awaiting review")
        summary = ((t["intake"] or {}).get("summary") or t["text"][:300])
        if choice == "reject":
            await self._set(tid, status="rejected")
            await self.memory.add(tid, summary, "rejected", note, None)
            await self.bus.publish(tid, "operator.rejected", {"actor": actor, "note": note})
            return {"status": "rejected"}

        run = next((r for r in t["runs"] if r["fingerprint"] == choice), None)
        if run is None:
            raise ValueError("unknown candidate fingerprint")
        fork = Fork(self.repo, label="operator-replay")
        ctx = self.domain.make_ctx(fork, t["user_id"], self.index)
        try:
            for call in run["plan"] or []:
                await self.domain.run_tool(ctx, call["tool"], call["args"])
            await self.domain.prepare_fork(fork, t["user_id"])
        except (ToolError, ScopeError, EntityNotFound, ValueError) as exc:
            raise ValueError(f"the approved plan no longer applies to the current state: {exc}")
        if fork.fingerprint() != choice:
            raise ValueError("current state differs from what the resolvers saw; the plan would now produce a "
                             "different change. Re-run the ticket instead.")
        invariants = self.domain.check_all(fork, t["user_id"])
        failed = [i for i in invariants if not i["passed"]]
        if failed and not override:
            raise ValueError("invariants fail for this candidate: " +
                             "; ".join(v for i in failed for v in i["violations"]) + " (override requires a note)")
        if failed and not note.strip():
            raise ValueError("an invariant override must be justified with a note")
        if not fork.diff():
            await self._set(tid, status="no_change", reply=run["reply"])
        else:
            res = await self.db.commit_write_set(self.workspace, tid, fork.touched_versions(), fork.write_set(),
                                                 choice, [d.as_dict() for d in fork.diff()], actor=f"operator:{actor}")
            await self._set(tid, status="committed", reply=run["reply"])
            await self.bus.publish(tid, "commit.done", {**res, "actor": actor, "override": bool(failed)})
        await self.memory.add(tid, summary, "approved", note, run["plan"])
        await self.bus.publish(tid, "operator.approved", {"actor": actor, "fingerprint": choice, "note": note,
                                                         "invariant_override": bool(failed)})
        return {"status": "committed" if fork.diff() else "no_change", "fingerprint": choice}

    async def rerun(self, tid: str) -> None:
        await self._set(tid, status="queued", attempts=0)
        await self.bus.publish(tid, "ticket.requeued", None)
        await self.queue.put(tid)
