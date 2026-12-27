"""tau2-bench tasks in *ticket mode*, with ground truth from replay.

Ticket mode: each task's own scenario text is sent verbatim as one
asynchronous support ticket.

* Retail: ``known_info`` + ``reason_for_call``.
* Airline: ``known_info`` + ``reason_for_call`` + ``task_instructions``. Airline
  tasks keep essential facts (which payment method, which flight) in their
  instructions; without them the request would be under-specified.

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

CONVERSATIONAL = re.compile(
    r"if the agent|confirm|change your mind|changed your mind|then (you )?(also )?(want|decide)|instead|"
    r"actually|again|unless|but if|if not|if they|if it|if you cannot|if that|if the|in that case", re.I)
# Airline tickets also carry the task instructions, so every conditional on the conversation is excluded.
AIRLINE_CONVERSATIONAL = re.compile(CONVERSATIONAL.pattern + r"|\bif\b|\bwhen (the )?agent|\bask (the )?agent|"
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


def load_db(domain: str = "retail") -> dict:
    return json.loads((get_domain(domain).data_dir / "db.json").read_text(encoding="utf-8"))


def ticket_text(task: dict, domain: str = "retail") -> str:
    ins = task["user_scenario"]["instructions"]
    parts = [ins["known_info"], ins["reason_for_call"]]
    if domain == "airline" and ins.get("task_instructions"):
        parts.append(ins["task_instructions"])
    return "\n\n".join(p.strip() for p in parts if p and p.strip())


def is_conversational(task: dict, domain: str = "retail") -> bool:
    ins = task["user_scenario"]["instructions"]
    if domain == "airline":
        return bool(AIRLINE_CONVERSATIONAL.search(f"{ins['reason_for_call']}\n{ins.get('task_instructions') or ''}"))
    return bool(CONVERSATIONAL.search(ins["reason_for_call"]))


def _retail_user(task: dict, db: dict) -> str | None:
    actions = task["evaluation_criteria"]["actions"] or []
    for a in actions:
        if a["name"] in ("get_user_details", "modify_user_address"):
            return a["arguments"]["user_id"]
    for a in actions:
        if "order_id" in a["arguments"] and a["arguments"]["order_id"] in db["orders"]:
            return db["orders"][a["arguments"]["order_id"]]["user_id"]
    for a in actions:
        args = a["arguments"]
        for uid, u in db["users"].items():
            if a["name"] == "find_user_id_by_email" and u["email"].lower() == args["email"].lower():
                return uid
            if a["name"] == "find_user_id_by_name_zip" and u["address"]["zip"] == args["zip"] and \
                    u["name"]["first_name"].lower() == args["first_name"].lower() and \
                    u["name"]["last_name"].lower() == args["last_name"].lower():
                return uid
    return None  # no customer action expected: ground truth is "no state change"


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
    domain = domain or get_domain("retail")
    fork = Fork(repo, label="ground-truth")
    ctx = domain.make_ctx(fork, user_id, index)
    for a in actions:
        if a["name"] in domain.tools and domain.tools[a["name"]].kind == WRITE:
            try:
                await domain.run_tool(ctx, a["name"], a["arguments"])
            except ToolError:
                # tau2 records a failing expected action as an error with no state
                # change (e.g. retail task 64 tries an exchange on a pending order,
                # then modifies it). Every tool validates before mutating: a no-op.
                pass
    await domain.prepare_fork(fork, user_id)
    return fork


def product_index_of(db: dict) -> dict[str, str]:
    return {item_id: pid for pid, p in db["products"].items() for item_id in p["variants"]}


async def load_tasks(include_conversational: bool = False, domain: str = "retail") -> list[BenchTask]:
    dom = get_domain(domain)
    db = load_db(domain)
    repo = MemoryRepository(db, dom.kinds)
    index = await dom.build_index(repo)
    tasks = json.loads((dom.data_dir / "tasks.json").read_text(encoding="utf-8"))
    split = json.loads((dom.data_dir / "split_tasks.json").read_text(encoding="utf-8"))
    split_of = {str(tid): name for name in ("train", "test") for tid in split.get(name, [])}
    who = _airline_user if domain == "airline" else _retail_user
    out = []
    for t in tasks:
        if not include_conversational and is_conversational(t, domain):
            continue
        user_id = who(t, db)
        actions = t["evaluation_criteria"]["actions"] or []
        fork = await replay(repo, user_id, actions, index, dom)
        out.append(BenchTask(str(t["id"]), split_of.get(str(t["id"]), "unsplit"), ticket_text(t, domain), user_id,
                             actions, fork.fingerprint(), [d.as_dict() for d in fork.diff()]))
    return out
