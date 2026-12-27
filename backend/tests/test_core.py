"""Deterministic tests of the core: forks, canonical diffs, tool validation, serializable commits."""

import copy

import pytest

from quorum.benchmark import load_db
from quorum.db import Database, MemoryRepository, SqlRepository, StaleStateError
from quorum.domain import get_domain
from quorum.domain.toolkit import ToolError
from quorum.store import EMPTY_FINGERPRINT, Fork

AIR = get_domain("airline")
DB = load_db()
USER, RID = "isabella_muller_2311", "PGAGLM"  # business cabin, not yet flown: cancellable


@pytest.fixture(scope="module")
async def env():
    repo = MemoryRepository(DB, AIR.kinds)
    return repo, await AIR.build_index(repo)


def gift_card():
    return next(p for p, m in DB["users"][USER]["payment_methods"].items() if m["source"] == "gift_card")


async def test_fork_isolation_and_canonical_fingerprint(env):
    repo, index = env
    snapshot = copy.deepcopy(DB["reservations"][RID])
    a, b = Fork(repo, "a"), Fork(repo, "b")
    await AIR.run_tool(AIR.make_ctx(a, USER, index), "cancel_reservation", {"reservation_id": RID})
    await AIR.run_tool(AIR.make_ctx(b, USER, index), "get_reservation_details", {"reservation_id": RID})  # read only
    await AIR.run_tool(AIR.make_ctx(b, USER, index), "cancel_reservation", {"reservation_id": RID.lower()})
    assert a.fingerprint() == b.fingerprint() != EMPTY_FINGERPRINT
    assert DB["reservations"][RID] == snapshot, "forks must never mutate committed state"


async def test_tool_argument_validation(env):
    repo, index = env
    ctx = AIR.make_ctx(Fork(repo), USER, index)
    with pytest.raises(ToolError):
        await AIR.run_tool(ctx, "cancel_reservation", {})
    with pytest.raises(ToolError):
        await AIR.run_tool(ctx, "drop_database", {})
    with pytest.raises(ToolError):
        await AIR.run_tool(ctx, "calculate", {"expression": "__import__('os')"})
    with pytest.raises(ToolError):
        await AIR.run_tool(ctx, "update_reservation_flights", {
            "reservation_id": RID, "cabin": "first", "flights": [], "payment_id": "x"})
    with pytest.raises(ToolError):
        await AIR.run_tool(ctx, "update_reservation_passengers", {
            "reservation_id": RID, "passengers": [{"first_name": "A"}]})
    with pytest.raises(ToolError):  # bag counts are integers; 2.5 bags never reaches business code
        await AIR.run_tool(ctx, "update_reservation_baggages", {
            "reservation_id": RID, "total_baggages": 2.5, "nonfree_baggages": 0, "payment_id": gift_card()})


async def test_commit_is_serializable_and_idempotent(tmp_path, env):
    database = Database(f"sqlite+aiosqlite:///{tmp_path / 't.sqlite3'}")
    await database.create()
    await database.seed("w", AIR.data_dir / "db.json", AIR.kinds)
    repo = SqlRepository(database, "w")
    _, index = env
    res0 = DB["reservations"][RID]
    f1, f2 = Fork(repo, "1"), Fork(repo, "2")
    await AIR.run_tool(AIR.make_ctx(f1, USER, index), "cancel_reservation", {"reservation_id": RID})
    await AIR.run_tool(AIR.make_ctx(f2, USER, index), "update_reservation_baggages", {
        "reservation_id": RID, "total_baggages": res0["total_baggages"] + 1,
        "nonfree_baggages": res0["nonfree_baggages"], "payment_id": gift_card()})

    res = await database.commit_write_set("w", "t1", f1.touched_versions(), f1.write_set(), f1.fingerprint(),
                                          [d.as_dict() for d in f1.diff()], "test")
    assert not res["idempotent_replay"]
    again = await database.commit_write_set("w", "t1", f1.touched_versions(), f1.write_set(), f1.fingerprint(), [], "test")
    assert again["idempotent_replay"] and again["commit_id"] == res["commit_id"]
    with pytest.raises(StaleStateError):  # f2 read the reservation before f1 committed
        await database.commit_write_set("w", "t2", f2.touched_versions(), f2.write_set(), f2.fingerprint(), [], "test")
    committed, version = await repo.get("reservation", RID)
    assert committed["status"] == "cancelled" and version == 2
