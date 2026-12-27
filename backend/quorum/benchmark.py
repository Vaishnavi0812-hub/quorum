"""tau2-bench retail tasks in *ticket mode*, with ground truth from replay.

Ticket mode: each task's own ``known_info`` and ``reason_for_call`` text is
sent verbatim as an asynchronous support ticket. Interactive tasks, whose
outcome depends on what the customer says mid-conversation (e.g. "if the
agent asks for confirmation, ..."), cannot be posed as one ticket. They are
excluded by a published, deterministic regex (``CONVERSATIONAL``), applied
before any model is run.

Ground truth is the canonical state diff produced by replaying the task's
expected write actions on a fresh fork of the benchmark database. A
resolution is correct iff its diff fingerprint equals the ground-truth
fingerprint, the same criterion as tau2's final-DB-state comparison.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

from quorum.db import MemoryRepository
from quorum.domain.retail.tools import TOOLS, WRITE, ToolContext, ToolError, run_tool
from quorum.store import Fork

DATA_DIR = Path(__file__).resolve().parents[2] / "data" / "retail"

CONVERSATIONAL = re.compile(
    r"if the agent|confirm|change your mind|changed your mind|then (you )?(also )?(want|decide)|instead|"
    r"actually|again|unless|but if|if not|if they|if it|if you cannot|if that|if the|in that case", re.I)


@dataclass
class BenchTask:
    task_id: str
    split: str
    ticket: str
    user_id: str | None
    expected_actions: list[dict]
    gt_fingerprint: str
    gt_diff: list[dict]


def load_db() -> dict:
    return json.loads((DATA_DIR / "db.json").read_text(encoding="utf-8"))


def ticket_text(task: dict) -> str:
    ins = task["user_scenario"]["instructions"]
    return f"{ins['known_info'].strip()}\n\n{ins['reason_for_call'].strip()}"


def _auth_user(task: dict, db: dict) -> str | None:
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


async def replay(repo: MemoryRepository, user_id: str | None, actions: list[dict], product_index: dict) -> Fork:
    fork = Fork(repo, label="ground-truth")
    ctx = ToolContext(fork, user_id, product_index)
    for a in actions:
        if a["name"] in TOOLS and TOOLS[a["name"]].kind == WRITE:
            try:
                await run_tool(ctx, a["name"], a["arguments"])
            except ToolError:
                # tau2 records a failing expected action as an error with no state
                # change (e.g. task 64 tries an exchange on a pending order, then
                # modifies it). Every tool validates before mutating, so it is a no-op.
                pass
    return fork


def product_index_of(db: dict) -> dict[str, str]:
    return {item_id: pid for pid, p in db["products"].items() for item_id in p["variants"]}


async def load_tasks(include_conversational: bool = False) -> list[BenchTask]:
    db = load_db()
    repo = MemoryRepository(db)
    index = product_index_of(db)
    tasks = json.loads((DATA_DIR / "tasks.json").read_text(encoding="utf-8"))
    split = json.loads((DATA_DIR / "split_tasks.json").read_text(encoding="utf-8"))
    split_of = {tid: name for name in ("train", "test") for tid in split.get(name, [])}
    out = []
    for t in tasks:
        reason = t["user_scenario"]["instructions"]["reason_for_call"]
        if not include_conversational and CONVERSATIONAL.search(reason):
            continue
        user_id = _auth_user(t, db)
        actions = t["evaluation_criteria"]["actions"] or []
        fork = await replay(repo, user_id, actions, index)
        out.append(BenchTask(t["id"], split_of.get(t["id"], "unsplit"), ticket_text(t), user_id, actions,
                             fork.fingerprint(), [d.as_dict() for d in fork.diff()]))
    return out
