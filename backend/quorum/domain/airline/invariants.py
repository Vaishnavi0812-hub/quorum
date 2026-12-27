"""Airline net-effect invariants: the policy rules the booking API does not check.

The airline policy states that the API does not enforce cancellation
eligibility or the flight-change rules, and that the agent must make sure they
apply. Relying on a language model for that is the failure mode Quorum exists
to contain. These checks run on the complete before/after state of every
proposed change, whatever sequence of tool calls produced it, and do not
depend on any model:

* SCOPE: only the authenticated customer's profile and reservations change;
  flights change only by seats being taken.
* IMMUTABLE: identity, route, trip type and insurance are fixed after booking;
  passenger count never changes; ledgers are append-only; a cancelled
  reservation is final.
* CANCEL: nothing flown, and booked within 24 h, or an airline-cancelled
  segment, or business cabin, or insured. Refunds mirror the payments exactly.
* CHANGE: basic economy flights cannot be changed; flown segments are kept;
  the itinerary still connects origin, destination and trip type; no cabin
  change after any segment has flown; a single non-certificate payment method.
* BAGS: bags can be added, never removed; the paid-bag count matches the
  membership/cabin allowance exactly ($50 per extra bag).
* BOOKING: at most 5 passengers; at most one certificate, one credit card and
  three gift cards, all already on the profile; the itinerary connects.
* COMPENSATION: at most one certificate, only for an eligible customer
  (silver/gold, insured, or business) on a reservation with an airline-cancelled
  flight ($100 x passengers) or a delayed flight that this same change modifies
  or cancels ($50 x passengers).
* MONEY: gift-card balances move exactly with the ledgers; no reservation is
  refunded more than was paid; certificates are only consumed by a booking.

One judgment stays with the agents: whether a cancellation reason is covered
by insurance (health or weather). The invariant accepts an insured
cancellation; quorum agreement is what decides it.
"""

from __future__ import annotations

from quorum.domain.airline.tools import NOW
from quorum.domain.base import Invariant, run_invariants
from quorum.store import Fork

TODAY = NOW[:10]
DAY_BEFORE = "2024-05-14T15:00:00"  # 24 hours before NOW
FREE_BAGS = {"regular": (0, 1, 2), "silver": (1, 2, 3), "gold": (2, 3, 4)}
CABIN_INDEX = {"basic_economy": 0, "economy": 1, "business": 2}
FIXED_FIELDS = ("reservation_id", "user_id", "created_at", "origin", "destination", "flight_type", "insurance")


def _changed(fork: Fork, kind: str):
    for key in sorted(fork.dirty):
        if key[0] == kind and fork.base_docs[key] != fork.working[key]:
            yield key[1], fork.base_docs[key], fork.working[key]


def _doc(fork: Fork, kind: str, eid: str) -> dict | None:
    return fork.working.get((kind, eid))


def _profile(fork: Fork, user_id: str | None) -> dict | None:
    return _doc(fork, "user", user_id) if user_id else None


def _status(fork: Fork, seg: dict) -> str | None:
    flight = _doc(fork, "flight", seg["flight_number"])
    day = (flight or {}).get("dates", {}).get(seg["date"])
    return day["status"] if day else None


def _flown(fork: Fork, seg: dict) -> bool:
    return seg["date"] < TODAY or _status(fork, seg) in ("flying", "landed")


def _connects(res: dict) -> str | None:
    """None if the segments form the reservation's trip; otherwise why not."""
    segs = res["flights"]
    if not segs:
        return "no flights"
    for a, b in zip(segs, segs[1:]):
        if a["destination"] != b["origin"]:
            return f"segments do not connect ({a['destination']} -> {b['origin']})"
    if segs[0]["origin"] != res["origin"]:
        return f"itinerary starts at {segs[0]['origin']}, reservation origin is {res['origin']}"
    stops = [s["destination"] for s in segs]
    if res["flight_type"] == "one_way" and stops[-1] != res["destination"]:
        return f"one-way itinerary ends at {stops[-1]}, not {res['destination']}"
    if res["flight_type"] == "round_trip" and (stops[-1] != res["origin"] or res["destination"] not in stops):
        return f"round trip must reach {res['destination']} and return to {res['origin']}"
    return None


def _pre_cancel(after: dict) -> list[dict]:
    """Payment history as it stood just before cancellation (the tool appends one refund per entry)."""
    hist = after["payment_history"]
    return hist[: len(hist) // 2] if after.get("status") == "cancelled" else hist


def _allowance(membership: str, cabin: str, passengers: int) -> int:
    return FREE_BAGS[membership][CABIN_INDEX[cabin]] * passengers


# ---------------------------------------------------------------- invariants

def scope(fork: Fork, user_id: str | None) -> list[str]:
    out = []
    for rid, before, after in _changed(fork, "reservation"):
        owner = (before or after)["user_id"]
        if owner != user_id:
            out.append(f"reservation {rid} belongs to {owner}, not the authenticated customer")
    for uid, _, _ in _changed(fork, "user"):
        if uid != user_id:
            out.append(f"profile {uid} is not the authenticated customer")
    for fn, before, after in _changed(fork, "flight"):
        strip = lambda f: {**f, "dates": {d: {k: v for k, v in x.items() if k != "available_seats"}
                                          for d, x in f["dates"].items()}}
        if strip(before) != strip(after):
            out.append(f"flight {fn}: schedule, status or prices modified")
        for d, day in after["dates"].items():
            for cabin, seats in (day.get("available_seats") or {}).items():
                if seats > before["dates"][d]["available_seats"][cabin] or seats < 0:
                    out.append(f"flight {fn} {d}: {cabin} seats went from "
                               f"{before['dates'][d]['available_seats'][cabin]} to {seats}")
    return out


def immutable(fork: Fork, _: str | None) -> list[str]:
    out = []
    for rid, before, after in _changed(fork, "reservation"):
        if before is None:
            continue
        for f in FIXED_FIELDS:
            if before.get(f) != after.get(f):
                what = "insurance cannot be added or removed after booking" if f == "insurance" else "is fixed"
                out.append(f"reservation {rid}: '{f}' changed ({what})")
        if len(after["passengers"]) != len(before["passengers"]):
            out.append(f"reservation {rid}: number of passengers changed "
                       f"({len(before['passengers'])} -> {len(after['passengers'])})")
        n = len(before["payment_history"])
        if after["payment_history"][:n] != before["payment_history"]:
            out.append(f"reservation {rid}: payment history rewritten (it is append-only)")
        if before.get("status") == "cancelled":
            out.append(f"reservation {rid}: already cancelled; it cannot change")
        elif after.get("status") not in (None, "cancelled"):
            out.append(f"reservation {rid}: unknown status '{after.get('status')}'")
    return out


def cancellation(fork: Fork, _: str | None) -> list[str]:
    out = []
    for rid, before, after in _changed(fork, "reservation"):
        if before is None or before.get("status") == "cancelled" or after.get("status") != "cancelled":
            continue
        flown = [s for s in before["flights"] if _flown(fork, s)]
        if flown:
            out.append(f"reservation {rid}: segment {flown[0]['flight_number']} on {flown[0]['date']} has already "
                       f"been flown; cancellation needs a human agent")
        # The cabin counts as it stood when cancelled: the policy allows upgrading first (paying the difference).
        eligible = (before["created_at"] >= DAY_BEFORE
                    or any(_status(fork, s) == "cancelled" for s in before["flights"])
                    or after["cabin"] == "business" or before["insurance"] == "yes")
        if not eligible:
            out.append(f"reservation {rid}: not cancellable (booked {before['created_at']}, more than 24 h ago; "
                       f"no airline-cancelled flight; {after['cabin']} cabin; no insurance)")
        key = lambda segs: [(x["flight_number"], x["date"]) for x in segs]
        if key(after["flights"]) != key(before["flights"]) or after["passengers"] != before["passengers"]:
            out.append(f"reservation {rid}: cancellation also changed flights or passengers")
        paid = _pre_cancel(after)
        refunds = after["payment_history"][len(paid):]
        expected = [{"payment_id": p["payment_id"], "amount": -p["amount"]} for p in paid]
        if len(paid) < len(before["payment_history"]) or sorted(map(repr, refunds)) != sorted(map(repr, expected)):
            out.append(f"reservation {rid}: refunds must reverse each payment to its own method")
    return out


def flight_change(fork: Fork, user_id: str | None) -> list[str]:
    out = []
    profile = _profile(fork, user_id) or {}
    for rid, before, after in _changed(fork, "reservation"):
        if before is None or after.get("status") == "cancelled":
            continue
        old = [(s["flight_number"], s["date"]) for s in before["flights"]]
        new = [(s["flight_number"], s["date"]) for s in after["flights"]]
        if old != new:
            # Judged on the final cabin: the policy lets a basic economy booking upgrade, then change flights.
            if after["cabin"] == "basic_economy":
                out.append(f"reservation {rid}: basic economy flights cannot be changed (upgrade the cabin first)")
            for s in before["flights"]:
                if _flown(fork, s) and (s["flight_number"], s["date"]) not in new:
                    out.append(f"reservation {rid}: flown segment {s['flight_number']} {s['date']} was removed")
            why = _connects(after)
            if why:
                out.append(f"reservation {rid}: {why}")
        if after["cabin"] != before["cabin"]:
            flown = [s for s in before["flights"] if _flown(fork, s)]
            if flown:
                out.append(f"reservation {rid}: cabin cannot change after {flown[0]['flight_number']} "
                           f"on {flown[0]['date']} has flown")
        if old != new or after["cabin"] != before["cabin"]:
            added = after["payment_history"][len(before["payment_history"]):]
            if len({p["payment_id"] for p in added}) > 1:
                out.append(f"reservation {rid}: a flight change uses a single payment or refund method")
            for p in added:
                src = (profile.get("payment_methods", {}).get(p["payment_id"]) or {}).get("source")
                if src not in ("credit_card", "gift_card"):
                    out.append(f"reservation {rid}: {p['payment_id']} is not a credit card or gift card on the profile")
    return out


def baggage(fork: Fork, user_id: str | None) -> list[str]:
    out = []
    profile = _profile(fork, user_id)
    for rid, before, after in _changed(fork, "reservation"):
        if after.get("status") == "cancelled":
            continue
        bags = (after["total_baggages"], after["nonfree_baggages"])
        if before is not None:
            if bags == (before["total_baggages"], before["nonfree_baggages"]):
                continue
            if after["total_baggages"] < before["total_baggages"]:
                out.append(f"reservation {rid}: checked bags can be added, not removed")
        if profile is None:
            out.append(f"reservation {rid}: cannot verify the bag allowance without the customer profile")
            continue
        free = _allowance(profile["membership"], after["cabin"], len(after["passengers"]))
        expected = max(0, after["total_baggages"] - free)
        if after["nonfree_baggages"] != expected:
            out.append(f"reservation {rid}: {after['total_baggages']} bags with {free} free "
                       f"({profile['membership']}, {after['cabin']}) means {expected} paid bags, "
                       f"not {after['nonfree_baggages']}")
    return out


def booking(fork: Fork, user_id: str | None) -> list[str]:
    out = []
    before_profile = fork.base_docs.get(("user", user_id)) or {}
    for rid, before, after in _changed(fork, "reservation"):
        if before is not None:
            continue
        if not 1 <= len(after["passengers"]) <= 5:
            out.append(f"new reservation {rid}: {len(after['passengers'])} passengers (1 to 5 allowed)")
        why = _connects(after)
        if why:
            out.append(f"new reservation {rid}: {why}")
        counts = {"certificate": 0, "credit_card": 0, "gift_card": 0}
        for p in after["payment_history"]:
            pm = before_profile.get("payment_methods", {}).get(p["payment_id"])
            if pm is None:
                out.append(f"new reservation {rid}: {p['payment_id']} is not on the customer's profile")
                continue
            counts[pm["source"]] += 1
        if counts["certificate"] > 1 or counts["credit_card"] > 1 or counts["gift_card"] > 3:
            out.append(f"new reservation {rid}: payment mix {counts} exceeds 1 certificate / 1 credit card / "
                       f"3 gift cards")
    return out


def compensation(fork: Fork, user_id: str | None) -> list[str]:
    out = []
    for uid, before, after in _changed(fork, "user"):
        issued = {k: v for k, v in after["payment_methods"].items()
                  if k not in before["payment_methods"] and v.get("source") == "certificate"}
        if not issued:
            continue
        if len(issued) > 1:
            out.append(f"{len(issued)} certificates issued; at most one per ticket")
        amount = next(iter(issued.values()))["amount"]
        reasons = []
        for rid in after["reservations"]:
            res_before = fork.base_docs.get(("reservation", rid)) or _doc(fork, "reservation", rid)
            if res_before is None:
                continue
            eligible = (after["membership"] in ("silver", "gold") or res_before["insurance"] == "yes"
                        or res_before["cabin"] == "business")
            statuses = {_status(fork, s) for s in res_before["flights"]}
            pax = len(res_before["passengers"])
            changed_now = ("reservation", rid) in fork.dirty and \
                fork.base_docs.get(("reservation", rid)) != _doc(fork, "reservation", rid)
            if eligible and "cancelled" in statuses and amount == 100 * pax:
                reasons.append(rid)
            if eligible and "delayed" in statuses and changed_now and amount == 50 * pax:
                reasons.append(rid)
        if not reasons:
            out.append(f"certificate of ${amount} has no policy basis: it needs an eligible customer (silver/gold, "
                       f"insured or business) with an airline-cancelled flight ($100 x passengers), or a delayed "
                       f"flight whose reservation this change modifies or cancels ($50 x passengers)")
    return out


def money(fork: Fork, user_id: str | None) -> list[str]:
    out = []
    debits: dict[str, float] = {}
    used_certificates = set()
    for rid, before, after in _changed(fork, "reservation"):
        paid = sum(p["amount"] for p in after["payment_history"])
        if paid < -0.005:
            out.append(f"reservation {rid}: refunds exceed payments by {-paid:.2f}")
        # Refunds of a cancellation reach the original methods within days: balances do not move now.
        # Charges made before the cancellation in the same change (e.g. an upgrade) do.
        new = _pre_cancel(after)[len(before["payment_history"]) if before else 0:]
        for p in new:
            debits[p["payment_id"]] = debits.get(p["payment_id"], 0) + p["amount"]
            if before is None:
                used_certificates.add(p["payment_id"])
    for uid, before, after in _changed(fork, "user"):
        for pm_id, pm in before["payment_methods"].items():
            now = after["payment_methods"].get(pm_id)
            if now is None:
                if not (pm["source"] == "certificate" and pm_id in used_certificates):
                    out.append(f"{pm_id} removed from the profile without being used for a booking")
                continue
            if pm["source"] == "gift_card":
                delta = round(now["amount"] - pm["amount"], 2)
                if abs(delta + round(debits.get(pm_id, 0), 2)) > 0.005:
                    out.append(f"gift card {pm_id}: balance moved {delta:+.2f} but the ledgers justify "
                               f"{-debits.get(pm_id, 0):+.2f}")
                if now["amount"] < -0.005:
                    out.append(f"gift card {pm_id}: negative balance")
            elif now != pm:
                out.append(f"{pm_id}: {pm['source']} details changed")
        for pm_id, pm in after["payment_methods"].items():
            if pm_id not in before["payment_methods"] and pm.get("source") != "certificate":
                out.append(f"{pm_id}: new payment methods cannot be added")
    return out


INVARIANTS: list[Invariant] = [
    Invariant("SCOPE", "Only the customer's own data changes; flights only lose seats", scope),
    Invariant("IMMUTABLE", "Route, trip type, insurance and passenger count fixed; ledgers append-only", immutable),
    Invariant("CANCEL", "Cancellation eligibility: unflown, and 24 h / airline-cancelled / business / insured", cancellation),
    Invariant("CHANGE", "Flight changes: not basic economy, itinerary intact, no cabin change after flying", flight_change),
    Invariant("BAGS", "Bags only added; paid bags match the membership allowance", baggage),
    Invariant("BOOKING", "New bookings: <= 5 passengers, payment mix, methods on profile", booking),
    Invariant("COMPENSATION", "Certificates only for eligible, verified disruptions", compensation),
    Invariant("MONEY", "Gift-card balances match ledgers; refunds bounded by payments", money),
]


def check_all(fork: Fork, user_id: str | None) -> list[dict]:
    return run_invariants(INVARIANTS, fork, user_id)


def money_moved(fork: Fork) -> float:
    """Total value of new ledger entries and certificates: the risk signal for approval tiers."""
    total = 0.0
    for _, before, after in _changed(fork, "reservation"):
        new = after["payment_history"][len(before["payment_history"]) if before else 0:]
        total += sum(abs(p["amount"]) for p in new)
    for _, before, after in _changed(fork, "user"):
        total += sum(v["amount"] for k, v in after["payment_methods"].items()
                     if k not in before["payment_methods"] and v.get("source") == "certificate")
    return round(total, 2)


async def prepare(fork: Fork, user_id: str | None) -> None:
    """Load (read-only) the entities the invariants inspect: the customer's profile, and the
    flights of every reservation in play. Reads join the fork's read set, so a commit is
    rejected as stale if a flight's status changed since the check."""
    rids = {key[1] for key in fork.dirty if key[0] == "reservation"}
    if user_id and await fork.exists("user", user_id):
        profile = _doc(fork, "user", user_id)
        if fork.base_docs.get(("user", user_id)) != profile:
            rids |= set(profile.get("reservations", []))  # a certificate may cite any reservation
    for rid in sorted(rids):
        if not await fork.exists("reservation", rid):
            continue
        before = fork.base_docs.get(("reservation", rid)) or {}
        for seg in before.get("flights", []) + _doc(fork, "reservation", rid).get("flights", []):
            await fork.exists("flight", seg["flight_number"])
