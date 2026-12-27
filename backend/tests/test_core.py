"""Deterministic tests of the core: forks, tools, invariants, ground truth, commit."""

import copy

import pytest

from quorum.benchmark import load_db, load_tasks, product_index_of, replay
from quorum.db import Database, MemoryRepository, SqlRepository, StaleStateError
from quorum.domain.retail.invariants import check_all
from quorum.domain.retail.tools import ScopeError, ToolContext, ToolError, run_tool
from quorum.store import EMPTY_FINGERPRINT, Fork


@pytest.fixture(scope="module")
def db():
    return load_db()


async def test_every_ground_truth_replays_and_passes_invariants():
    tasks = await load_tasks(include_conversational=True)
    assert len(tasks) == 114
    db = load_db()
    repo, index = MemoryRepository(db), product_index_of(db)
    for t in tasks:
        fork = await replay(repo, t.user_id, t.expected_actions, index)
        failed = [r for r in check_all(fork, t.user_id) if not r["passed"]]
        assert not failed, (t.task_id, failed)


async def test_ticket_mode_subset_is_stable():
    tasks = await load_tasks()
    assert len(tasks) == 58
    assert {t.split for t in tasks} <= {"train", "test", "unsplit"}


async def test_fork_isolation_and_canonical_fingerprint(db):
    repo, index = MemoryRepository(db), product_index_of(db)
    order_id = next(o for o, d in db["orders"].items() if d["status"] == "pending")
    user_id = db["orders"][order_id]["user_id"]
    snapshot = copy.deepcopy(db["orders"][order_id])

    a, b = Fork(repo, "a"), Fork(repo, "b")
    await run_tool(ToolContext(a, user_id, index), "cancel_pending_order", {"order_id": order_id, "reason": "no longer needed"})
    await run_tool(ToolContext(b, user_id, index), "get_order_details", {"order_id": order_id})  # read only
    await run_tool(ToolContext(b, user_id, index), "cancel_pending_order", {"order_id": order_id, "reason": "no longer needed"})
    assert a.fingerprint() == b.fingerprint() != EMPTY_FINGERPRINT
    assert db["orders"][order_id] == snapshot, "forks must never mutate committed state"

    c = Fork(repo, "c")
    await run_tool(ToolContext(c, user_id, index), "cancel_pending_order", {"order_id": order_id, "reason": "ordered by mistake"})
    assert c.fingerprint() != a.fingerprint()


async def test_scope_enforced_against_other_customers(db):
    repo, index = MemoryRepository(db), product_index_of(db)
    order_id, order = next((o, d) for o, d in db["orders"].items() if d["status"] == "pending")
    other = next(u for u in db["users"] if u != order["user_id"])
    with pytest.raises(ScopeError):
        await run_tool(ToolContext(Fork(repo), other, index), "cancel_pending_order",
                       {"order_id": order_id, "reason": "no longer needed"})
    with pytest.raises(ScopeError):
        await run_tool(ToolContext(Fork(repo), None, index), "get_user_details", {"user_id": other})


async def test_tool_argument_validation(db):
    ctx = ToolContext(Fork(MemoryRepository(db)), "x", {})
    with pytest.raises(ToolError):
        await run_tool(ctx, "cancel_pending_order", {"order_id": "#W1"})
    with pytest.raises(ToolError):
        await run_tool(ctx, "drop_database", {})
    with pytest.raises(ToolError):
        await run_tool(ctx, "calculate", {"expression": "__import__('os')"})


async def test_invariant_catches_modification_after_item_change(db):
    """The address tool allows 'pending (item modified)'; policy does not. The invariant catches it."""
    repo, index = MemoryRepository(db), product_index_of(db)
    order_id, order = next((o, d) for o, d in db["orders"].items() if d["status"] == "pending")
    item = order["items"][0]
    product = db["products"][item["product_id"]]
    new_item = next((v for k, v in product["variants"].items() if k != item["item_id"] and v["available"]), None)
    if new_item is None:
        pytest.skip("no alternative variant")
    pay = order["payment_history"][0]["payment_method_id"]
    fork = Fork(repo)
    ctx = ToolContext(fork, order["user_id"], index)
    await run_tool(ctx, "modify_pending_order_items", {"order_id": order_id, "item_ids": [item["item_id"]],
                                                        "new_item_ids": [new_item["item_id"]], "payment_method_id": pay})
    # Re-base: simulate a later ticket acting on the now item-modified order.
    later_repo = MemoryRepository(db)
    later_repo.docs[("order", order_id)] = fork.working[("order", order_id)]
    later = Fork(later_repo)
    addr = {"address1": "1 Main St", "address2": "", "city": "X", "state": "CA", "country": "USA", "zip": "90001"}
    await run_tool(ToolContext(later, order["user_id"], index), "modify_pending_order_address", {"order_id": order_id, **addr})
    status = next(r for r in check_all(later, order["user_id"]) if r["code"] == "STATUS")
    assert not status["passed"]


async def test_commit_is_serializable_and_idempotent(tmp_path, db):
    database = Database(f"sqlite+aiosqlite:///{tmp_path / 't.sqlite3'}")
    await database.create()
    from quorum.domain import get_domain
    retail = get_domain("retail")
    await database.seed("w", retail.data_dir / "db.json", retail.kinds)
    repo = SqlRepository(database, "w")
    index = product_index_of(db)
    order_id, order = next((o, d) for o, d in db["orders"].items() if d["status"] == "pending")

    f1, f2 = Fork(repo, "1"), Fork(repo, "2")
    for f, reason in ((f1, "no longer needed"), (f2, "ordered by mistake")):
        await run_tool(ToolContext(f, order["user_id"], index), "cancel_pending_order", {"order_id": order_id, "reason": reason})

    res = await database.commit_write_set("w", "t1", f1.touched_versions(), f1.write_set(), f1.fingerprint(),
                                          [d.as_dict() for d in f1.diff()], "test")
    assert not res["idempotent_replay"]
    again = await database.commit_write_set("w", "t1", f1.touched_versions(), f1.write_set(), f1.fingerprint(), [], "test")
    assert again["idempotent_replay"] and again["commit_id"] == res["commit_id"]
    with pytest.raises(StaleStateError):  # f2 read the order before f1 committed
        await database.commit_write_set("w", "t2", f2.touched_versions(), f2.write_set(), f2.fingerprint(), [], "test")
    committed, version = await repo.get("order", order_id)
    assert committed["status"] == "cancelled" and committed["cancel_reason"] == "no longer needed" and version == 2
