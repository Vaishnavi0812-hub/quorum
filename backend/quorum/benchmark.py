"""tau2-bench airline tasks in *ticket mode*, with ground truth from replay.

Ticket mode: each task's own scenario text (``known_info`` + ``reason_for_call``
+ ``task_instructions``) is sent verbatim as one asynchronous support ticket.
Airline tasks keep essential facts (which payment method, which flight) in
their instructions; without them the request would be under-specified.

Interactive tasks, whose outcome depends on what the customer says
mid-conversation ("if the agent asks for confirmation, ..."), cannot be posed
as one ticket. They are excluded by a published, deterministic regex applied
to the text that becomes the ticket, before any model is run.

Ground truth is the canonical state diff produced by replaying the task's
expected write actions on a fresh fork of the benchmark database. A
resolution is correct iff its diff fingerprint equals the ground-truth
fingerprint, the same criterion as tau2's final-DB-state comparison.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass

from quorum.db import MemoryRepository
from quorum.domain import get_domain
from quorum.domain.base import Domain
from quorum.domain.toolkit import WRITE, ToolError
from quorum.store import Fork

# Tickets carry the task instructions, so every task with a conditional on the conversation is excluded.
CONVERSATIONAL = re.compile(
    r"if the agent|confirm|change your mind|changed your mind|then (you )?(also )?(want|decide)|instead|"
    r"actually|again|unless|but if|in that case|\bif\b|\bwhen (the )?agent|\bask (the )?agent|"
    r"\bagent (asks|says|tells|mentions|offers)", re.I)
USER_ID = re.compile(r"user id is:?\s*'?([a-z]+_[a-z]+_\d+)", re.I)


@dataclass
class BenchTask:
    task_id: str
    split: str
    ticket: str
    user_id: str | None
    expected_actions: list[dict]
    gt_fingerprint: str
    gt_diff: list[dict]


def load_db(domain: str = "airline") -> dict:
    return json.loads((get_domain(domain).data_dir / "db.json").read_text(encoding="utf-8"))


def ticket_text(task: dict) -> str:
    ins = task["user_scenario"]["instructions"]
    parts = [ins["known_info"], ins["reason_for_call"], ins.get("task_instructions")]
    return "\n\n".join(p.strip() for p in parts if p and p.strip())


def is_conversational(task: dict) -> bool:
    ins = task["user_scenario"]["instructions"]
    return bool(CONVERSATIONAL.search(f"{ins['reason_for_call']}\n{ins.get('task_instructions') or ''}"))


def _airline_user(task: dict, db: dict) -> str | None:
    for a in task["evaluation_criteria"]["actions"] or []:
        args = a["arguments"]
        if args.get("user_id") in db["users"]:
            return args["user_id"]
        if args.get("reservation_id") in db["reservations"]:
            return db["reservations"][args["reservation_id"]]["user_id"]
    m = USER_ID.search(task["user_scenario"]["instructions"]["known_info"])
    return m.group(1).lower() if m else None


async def replay(repo: MemoryRepository, user_id: str | None, actions: list[dict], index: dict,
                 domain: Domain | None = None) -> Fork:
    domain = domain or get_domain("airline")
    fork = Fork(repo, label="ground-truth")
    ctx = domain.make_ctx(fork, user_id, index)
    for a in actions:
        if a["name"] in domain.tools and domain.tools[a["name"]].kind == WRITE:
            try:
                await domain.run_tool(ctx, a["name"], a["arguments"])
            except ToolError:
                # tau2 records a failing expected action as an error with no state
                # change. Every tool validates before mutating, so it is a no-op.
                pass
    await domain.prepare_fork(fork, user_id)
    return fork



async def load_tasks(include_conversational: bool = False, domain: str = "airline") -> list[BenchTask]:
    dom = get_domain(domain)
    db = load_db(domain)
    repo = MemoryRepository(db, dom.kinds)
    index = await dom.build_index(repo)
    tasks = json.loads((dom.data_dir / "tasks.json").read_text(encoding="utf-8"))
    split = json.loads((dom.data_dir / "split_tasks.json").read_text(encoding="utf-8"))
    split_of = {str(tid): name for name in ("train", "test") for tid in split.get(name, [])}
    out = []
    for t in tasks:
        if not include_conversational and is_conversational(t):
            continue
        user_id = _airline_user(t, db)
        actions = t["evaluation_criteria"]["actions"] or []
        fork = await replay(repo, user_id, actions, index, dom)
        out.append(BenchTask(str(t["id"]), split_of.get(str(t["id"]), "unsplit"), ticket_text(t), user_id,
                             actions, fork.fingerprint(), [d.as_dict() for d in fork.diff()]))
    return out
