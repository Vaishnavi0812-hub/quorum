"""Benchmark Quorum against single-agent baselines on tau2-bench (retail or airline, ticket mode).

For every task, the real intake agent and N resolver agents (one per provider)
run against a fresh in-memory copy of the benchmark database. Each resolver's
proposed state change is fingerprinted and compared to the ground-truth
fingerprint (the expected actions replayed through the same tools).

From the SAME runs we score:
  * each single resolver used alone (the baseline: commit whatever one agent proposes);
  * Quorum majority (k of N) and Quorum unanimous, with invariants.

Outcomes per ticket:
  correct        = committed/no-op state equals ground truth
  harmful        = a state change was committed that differs from ground truth (the costly error)
  deferred       = not auto-resolved (escalated to a human, or the agent failed / declined)

Usage:  python -m eval.run_eval [--domain airline] --split test [--limit 10] [--out name]
The run is resumable: tasks already present in <out>.jsonl are skipped.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
load_dotenv(ROOT / ".env")

from quorum.agents import run_intake, run_resolver  # noqa: E402
from quorum.arbiter import QuorumPolicy, decide  # noqa: E402
from quorum.benchmark import load_db, load_tasks  # noqa: E402
from quorum.db import MemoryRepository  # noqa: E402
from quorum.domain import get_domain  # noqa: E402
from quorum.llm import LLMError, LLMPool, providers_from_env  # noqa: E402
from quorum.store import EMPTY_FINGERPRINT  # noqa: E402

RESULTS = ROOT / "eval" / "results"


def classify(fp: str | None, gt: str) -> str:
    if fp is None:
        return "deferred"
    if fp == gt:
        return "correct"
    if fp == EMPTY_FINGERPRINT:
        return "deferred"  # a wrong "do nothing" leaves state untouched: a miss, not damage
    return "harmful"


async def run_task(pool: LLMPool, task, db: dict, index: dict, providers: list[str], domain) -> dict:
    repo = MemoryRepository(db, domain.kinds)
    t0 = time.time()
    record = {"task_id": task.task_id, "split": task.split, "gt": task.gt_fingerprint,
              "gt_changes": len(task.gt_diff), "providers": providers}
    intake_provider = next((p for p in providers if pool.states[p].available), providers[0])
    intake, usage, _ = await run_intake(pool, intake_provider, task.ticket, domain)
    auth = await domain.authenticate(repo, intake)
    record["auth"] = {"user_id": auth.user_id, "method": auth.method, "correct": auth.user_id == task.user_id}
    record["intake_tokens"] = usage.tokens_in + usage.tokens_out
    if not auth.user_id:
        record.update(resolvers=[], latency_s=round(time.time() - t0, 1))
        return record
    outcomes = await asyncio.gather(*(
        run_resolver(slot=i, pool=pool, provider=p, repo=repo, domain=domain, user_id=auth.user_id,
                     ticket=task.ticket, intake=intake, index=index, precedents=[])
        for i, p in enumerate(providers)))
    record["resolvers"] = [{"slot": o.slot, "provider": o.provider, "model": o.model, "status": o.status,
                            "fingerprint": o.fingerprint, "error": o.error, "calls": o.usage.calls,
                            "tokens": o.usage.tokens_in + o.usage.tokens_out,
                            "diff": o.diff()} for o in outcomes]
    for mode in ("majority", "unanimous"):
        d = decide(outcomes, auth.user_id, QuorumPolicy(k=2, mode=mode, auto_commit_limit=1e12), domain)
        record[f"quorum_{mode}"] = {"outcome": d["outcome"], "winner": d.get("winner"), "reason": d["reason"]}
    record["latency_s"] = round(time.time() - t0, 1)
    return record


def score(records: list[dict]) -> dict:
    n = len(records)
    out: dict = {"tasks": n}
    if not n:
        return out
    providers = sorted({r["provider"] for rec in records for r in rec.get("resolvers", [])})
    for p in providers:
        tally = {"correct": 0, "harmful": 0, "deferred": 0}
        unavailable = 0  # quota / rate limit / network failures: the model never got to decide
        for rec in records:
            r = next((x for x in rec.get("resolvers", []) if x["provider"] == p), None)
            tally[classify(r["fingerprint"] if r else None, rec["gt"])] += 1
            if r and r.get("status") == "failed" and not (r.get("error") or "").startswith("bad_output"):
                unavailable += 1
        out[f"single:{p}"] = {k: v / n for k, v in tally.items()} | {"n": n, "unavailable": unavailable / n}
    for mode in ("majority", "unanimous"):
        tally = {"correct": 0, "harmful": 0, "deferred": 0}
        for rec in records:
            q = rec.get(f"quorum_{mode}")
            if not q or q["outcome"] not in ("commit", "no_action"):
                tally["deferred"] += 1
            else:
                tally[classify(q["winner"], rec["gt"])] += 1
        auto = tally["correct"] + tally["harmful"]
        out[f"quorum:{mode}"] = {k: v / n for k, v in tally.items()} | {
            "n": n, "precision_when_autonomous": (tally["correct"] / auto) if auto else None}
    out["auth_accuracy"] = sum(1 for r in records if r["auth"]["correct"]) / n
    out["avg_llm_calls_per_ticket"] = sum(1 + sum(x["calls"] for x in r.get("resolvers", [])) for r in records) / n
    out["avg_tokens_per_ticket"] = sum(r.get("intake_tokens", 0) + sum(x["tokens"] for x in r.get("resolvers", []))
                                       for r in records) / n
    out["avg_latency_s"] = sum(r.get("latency_s", 0) for r in records) / n
    return out


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--domain", default="retail", choices=["retail", "airline"])
    ap.add_argument("--split", default="test", choices=["train", "test", "all"])
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--out", default=None)
    ap.add_argument("--providers", default="", help="comma list; default = all configured")
    args = ap.parse_args()

    configs = providers_from_env()
    if args.providers:
        wanted = args.providers.split(",")
        configs = [c for c in configs if c.name in wanted]
    if not configs:
        sys.exit("No model providers configured. Add free API keys to backend/.env (see README).")
    pool = LLMPool(configs)
    providers = [c.name for c in configs][:3]
    if len(providers) < 3:
        providers = [providers[i % len(providers)] for i in range(3)]
        print(f"note: only {len(set(providers))} provider(s) configured; resolver diversity is reduced")

    domain = get_domain(args.domain)
    tasks = [t for t in await load_tasks(domain=args.domain) if args.split == "all" or t.split == args.split]
    if args.limit:
        tasks = tasks[: args.limit]
    name = args.out or (f"{args.domain}-" if args.domain != "retail" else "") + \
        f"{args.split}-{'+'.join(sorted(set(providers)))}"
    RESULTS.mkdir(parents=True, exist_ok=True)
    path = RESULTS / f"{name}.jsonl"
    done = {json.loads(line)["task_id"] for line in path.read_text().splitlines()} if path.exists() else set()
    db = load_db(args.domain)
    index = await domain.build_index(MemoryRepository(db, domain.kinds))

    for task in tasks:
        if task.task_id in done:
            continue
        try:
            rec = await run_task(pool, task, db, index, providers, domain)
        except LLMError as exc:
            print(f"task {task.task_id}: stopped ({exc.kind}: {exc}). Re-run later to resume.")
            break
        with path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(rec) + "\n")
        res = {r["provider"]: classify(r["fingerprint"], rec["gt"]) for r in rec.get("resolvers", [])}
        print(f"task {task.task_id:>4}  auth={'ok' if rec['auth']['correct'] else 'FAIL'}  {res}  "
              f"majority={rec.get('quorum_majority', {}).get('outcome')}  {rec['latency_s']}s", flush=True)

    records = [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []
    summary = {"name": name, "domain": args.domain, "split": args.split, "providers": providers,
               "models": {c.name: c.model for c in configs}, "generated_at": time.time(), **score(records)}
    (RESULTS / f"{name}.summary.json").write_text(json.dumps(summary, indent=2))
    print(json.dumps(summary, indent=2))
    await pool.aclose()


if __name__ == "__main__":
    asyncio.run(main())
