"""The traveller's view of their own bookings: trips, flight status, bags and money, in plain terms.

Read-only. It shows facts from the system of record; it never decides what the policy allows.
That is the agents' job, checked by the invariants.
"""

from __future__ import annotations

from quorum.domain.airline.invariants import DAY_BEFORE, TODAY, _allowance
from quorum.domain.airline.tools import NOW
from quorum.store import EntityNotFound, Repository

CITY = {
    "SFO": "San Francisco", "JFK": "New York", "LAX": "Los Angeles", "ORD": "Chicago", "DFW": "Dallas",
    "DEN": "Denver", "SEA": "Seattle", "ATL": "Atlanta", "MIA": "Miami", "BOS": "Boston", "PHX": "Phoenix",
    "IAH": "Houston", "LAS": "Las Vegas", "MCO": "Orlando", "EWR": "Newark", "CLT": "Charlotte",
    "MSP": "Minneapolis", "DTW": "Detroit", "PHL": "Philadelphia", "LGA": "New York LaGuardia",
}


def payment_label(pm: dict | None, pid: str) -> str:
    if not pm:
        return pid.split("_")[0].replace("credit", "card")
    if pm["source"] == "credit_card":
        return f"{pm.get('brand', 'card').title()} card ending {pm.get('last_four', '····')}"
    if pm["source"] == "gift_card":
        return f"Gift card (balance ${pm['amount']:g})"
    return f"Travel certificate (${pm['amount']:g})"


async def _flight_day(repo: Repository, seg: dict) -> dict:
    try:
        flight, _ = await repo.get("flight", seg["flight_number"])
    except EntityNotFound:
        return {"status": "unknown"}
    day = flight["dates"].get(seg["date"], {})
    return {"status": day.get("status", "unknown"),
            "departs": flight["scheduled_departure_time_est"][:5], "arrives": flight["scheduled_arrival_time_est"][:5],
            "actual_departure": day.get("actual_departure_time_est"), "estimated_departure": day.get("estimated_departure_time_est")}


async def traveller_view(repo: Repository, user_id: str) -> dict:
    user, _ = await repo.get("user", user_id)
    methods = user["payment_methods"]
    trips = []
    for rid in user.get("reservations", []):
        try:
            r, version = await repo.get("reservation", rid)
        except EntityNotFound:
            continue
        legs = []
        for s in r["flights"]:
            legs.append({**{k: s[k] for k in ("flight_number", "origin", "destination", "date", "price")},
                         **await _flight_day(repo, s)})
        flown = all(l["date"] < TODAY or l["status"] in ("flying", "landed") for l in legs)
        status = "cancelled" if r.get("status") == "cancelled" else "completed" if flown else "upcoming"
        paid = sum(p["amount"] for p in r["payment_history"] if p["amount"] > 0)
        refunded = -sum(p["amount"] for p in r["payment_history"] if p["amount"] < 0)
        trips.append({
            "reservation_id": rid, "version": version, "status": status,
            "origin": r["origin"], "destination": r["destination"],
            "origin_city": CITY.get(r["origin"], r["origin"]), "destination_city": CITY.get(r["destination"], r["destination"]),
            "flight_type": r["flight_type"], "cabin": r["cabin"],
            "first_date": min(l["date"] for l in legs) if legs else None,
            "legs": legs,
            "passengers": [f"{p['first_name']} {p['last_name']}" for p in r["passengers"]],
            "bags": {"total": r["total_baggages"], "paid": r["nonfree_baggages"],
                     "free_allowance": _allowance(user["membership"], r["cabin"], len(r["passengers"]))},
            "insurance": r["insurance"] == "yes",
            "booked_at": r["created_at"], "booked_today": r["created_at"] >= DAY_BEFORE,
            "paid": paid, "refunded": refunded,
            "payments": [{"label": payment_label(methods.get(p["payment_id"]), p["payment_id"]), "amount": p["amount"]}
                         for p in r["payment_history"]],
            "disruption": next((l["status"] for l in legs if l["status"] in ("cancelled", "delayed")), None),
        })
    order = {"upcoming": 0, "completed": 1, "cancelled": 2}
    trips.sort(key=lambda t: (order[t["status"]], t["first_date"] or ""))
    return {
        "user_id": user["user_id"],
        "first_name": user["name"]["first_name"], "last_name": user["name"]["last_name"],
        "membership": user["membership"],
        "today": NOW,
        "wallet": [{"id": k, "label": payment_label(v, k), "source": v["source"]} for k, v in methods.items()],
        "trips": trips,
    }


async def payment_labels(repo: Repository, user_id: str) -> dict[str, str]:
    user, _ = await repo.get("user", user_id)
    return {k: payment_label(v, k) for k, v in user["payment_methods"].items()}
