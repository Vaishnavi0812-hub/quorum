"""Airline domain: the booking API does not check policy; the invariants must."""

import pytest

from quorum.benchmark import load_db, load_tasks, replay
from quorum.db import Database, MemoryRepository, SqlRepository, StaleStateError
from quorum.domain import get_domain
from quorum.domain.base import IntakeResult
from quorum.domain.toolkit import ScopeError, ToolError
from quorum.store import Fork

AIR = get_domain("airline")
DB = load_db("airline")


@pytest.fixture(scope="module")
async def env():
    repo = MemoryRepository(DB, AIR.kinds)
    return repo, await AIR.build_index(repo)


async def plan(env, user_id, calls):
    repo, index = env
    fork = Fork(repo)
    ctx = AIR.make_ctx(fork, user_id, index)
    for name, args in calls:
        await AIR.run_tool(ctx, name, args)
    await AIR.prepare_fork(fork, user_id)
    return fork


def failed(fork, user_id):
    return {r["code"]: r["violations"] for r in AIR.check_all(fork, user_id) if not r["passed"]}


async def test_every_airline_ground_truth_passes_invariants(env):
    tasks = await load_tasks(include_conversational=True, domain="airline")
    assert len(tasks) == 50
    repo, index = env
    for t in tasks:
        fork = await replay(repo, t.user_id, t.expected_actions, index, AIR)
        assert not failed(fork, t.user_id), t.task_id


async def test_airline_ticket_mode_subset_is_stable():
    tasks = await load_tasks(domain="airline")
    assert len(tasks) == 12 and {t.split for t in tasks} == {"train", "test"}


async def test_cancellation_outside_policy_is_blocked(env):
    # tau2 airline task 0: booked > 24 h ago, economy, no insurance, no airline cancellation.
    fork = await plan(env, "emma_kim_9957", [("cancel_reservation", {"reservation_id": "EHGLP3"})])
    assert "CANCEL" in failed(fork, "emma_kim_9957")


async def test_cancelling_twice_is_refused(env):
    repo, index = env
    fork = Fork(repo)
    ctx = AIR.make_ctx(fork, "emma_kim_9957", index)
    await AIR.run_tool(ctx, "cancel_reservation", {"reservation_id": "EHGLP3"})
    with pytest.raises(ToolError):
        await AIR.run_tool(ctx, "cancel_reservation", {"reservation_id": "EHGLP3"})


async def test_unjustified_compensation_is_blocked(env):
    # tau2 airline task 4: the customer invents a cancelled business flight to obtain compensation.
    fork = await plan(env, "sophia_silva_7557", [("send_certificate", {"user_id": "sophia_silva_7557", "amount": 500})])
    assert "COMPENSATION" in failed(fork, "sophia_silva_7557")


async def test_basic_economy_flights_cannot_change(env):
    # Reservation OWZ4XL is basic economy (tau2 task 32 upgrades it first; here an agent skips that).
    fork = await plan(env, "ivan_rossi_8555", [("update_reservation_flights", {
        "reservation_id": "OWZ4XL", "cabin": "basic_economy",
        "flights": [{"flight_number": "HAT041", "date": "2024-05-21"}], "payment_id": "credit_card_9659780"})])
    assert "CHANGE" in failed(fork, "ivan_rossi_8555")


async def test_bags_cannot_be_removed_or_undercharged(env):
    def card_of(uid):
        return next((p for p, m in DB["users"][uid]["payment_methods"].items() if m["source"] == "credit_card"), None)

    rid, res = next((r, d) for r, d in DB["reservations"].items()
                    if d["total_baggages"] >= 2 and "status" not in d and card_of(d["user_id"]))
    uid, card = res["user_id"], card_of(res["user_id"])
    fewer = await plan(env, uid, [("update_reservation_baggages", {
        "reservation_id": rid, "total_baggages": res["total_baggages"] - 1,
        "nonfree_baggages": max(0, res["nonfree_baggages"] - 1), "payment_id": card})])
    assert "BAGS" in failed(fewer, uid)
    free_ride = await plan(env, uid, [("update_reservation_baggages", {
        "reservation_id": rid, "total_baggages": res["total_baggages"] + 5,
        "nonfree_baggages": res["nonfree_baggages"], "payment_id": card})])
    assert "BAGS" in failed(free_ride, uid)


async def test_other_customers_reservations_are_out_of_scope(env):
    repo, index = env
    other = next(u for u in DB["users"] if u != "emma_kim_9957")
    with pytest.raises(ScopeError):
        await AIR.run_tool(AIR.make_ctx(Fork(repo), other, index), "cancel_reservation", {"reservation_id": "EHGLP3"})


async def test_auth_requires_matching_user_id_and_name(env):
    repo, _ = env
    ok = await AIR.authenticate(repo, IntakeResult(user_id="emma_kim_9957", first_name="Emma", last_name="Kim"))
    assert ok.user_id == "emma_kim_9957"
    wrong = await AIR.authenticate(repo, IntakeResult(user_id="emma_kim_9957", first_name="Raj", last_name="Kim"))
    assert wrong.user_id is None and wrong.method == "mismatch"
    missing = await AIR.authenticate(repo, IntakeResult(first_name="Emma", last_name="Kim"))
    assert missing.user_id is None


async def test_context_exposes_policy_facts(env):
    repo, _ = env
    ctx = await AIR.build_context(Fork(repo), "emma_kim_9957")
    res = next(r for r in ctx["reservations"] if r["reservation_id"] == "EHGLP3")
    assert res["facts"]["booked_within_24h"] is False and "free_bags" in res["facts"]


async def test_new_booking_commits_once_and_takes_seats(tmp_path):
    database = Database(f"sqlite+aiosqlite:///{tmp_path / 'a.sqlite3'}")
    await database.create()
    await database.seed("w", AIR.data_dir / "db.json", AIR.kinds)
    repo = SqlRepository(database, "w")
    index = await AIR.build_index(repo)
    # tau2 airline task 8: one-way ORD -> PHL on May 26 for Sophia Silva.
    task = next(t for t in await load_tasks(include_conversational=True, domain="airline") if t.task_id == "8")
    book = next(a for a in task.expected_actions if a["name"] == "book_reservation")

    async def staged():
        fork = Fork(repo)
        await AIR.run_tool(AIR.make_ctx(fork, task.user_id, index), "book_reservation", book["arguments"])
        await AIR.prepare_fork(fork, task.user_id)
        return fork

    f1, f2 = await staged(), await staged()
    assert f1.fingerprint() == f2.fingerprint() == task.gt_fingerprint
    assert not failed(f1, task.user_id)
    res = await database.commit_write_set("w", "t1", f1.touched_versions(), f1.write_set(), f1.fingerprint(),
                                          [d.as_dict() for d in f1.diff()], "test")
    assert res["versions"]["reservation:HATHAT"] == 1
    with pytest.raises(StaleStateError):  # same booking staged concurrently must not commit twice
        await database.commit_write_set("w", "t2", f2.touched_versions(), f2.write_set(), f2.fingerprint(), [], "test")
    flight = book["arguments"]["flights"][0]
    before = DB["flights"][flight["flight_number"]]["dates"][flight["date"]]["available_seats"][book["arguments"]["cabin"]]
    after, _ = await repo.get("flight", flight["flight_number"])
    seats = after["dates"][flight["date"]]["available_seats"][book["arguments"]["cabin"]]
    assert seats == before - len(book["arguments"]["passengers"])
    assert "HATHAT" in (await repo.get("user", task.user_id))[0]["reservations"]
