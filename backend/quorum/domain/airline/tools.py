"""Airline operations tools, executed against a Fork.

Semantics follow the airline domain of tau2-bench (Sierra Research, MIT
License) so results can be scored against that benchmark's ground truth. This
module is an independent async implementation over Quorum's copy-on-write
store.

As in the benchmark, the write tools do NOT enforce the airline's business
policy (cancellation eligibility, basic-economy restrictions, baggage
allowances, compensation rules). The benchmark's policy says so explicitly:
"The API does not check these for the agent". In Quorum those rules are
deterministic net-effect invariants (``invariants.py``) that run on every
proposed change before it can be committed. The tools add what a production
deployment needs:

* **Scope enforcement**: every tool is bound to the authenticated customer.
* **Typed validation** of nested arguments (flights, passengers, payments).
* **Numeric canonicalisation** (340.0 == 340), so that agents that agree on a
  change also agree on its fingerprint.
* One guard the benchmark lacks: an already-cancelled reservation cannot be
  cancelled (and refunded) a second time.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from quorum.domain.toolkit import READ, WRITE, ScopeError, ToolError, ToolSpec, calculate, run_registered
from quorum.store import EntityNotFound, Fork

NOW = "2024-05-15T15:00:00"
BAG_FEE = 50
INSURANCE_FEE = 30
CABINS = ("basic_economy", "economy", "business")
AIRPORTS = {
    "SFO": "San Francisco", "JFK": "New York", "LAX": "Los Angeles", "ORD": "Chicago", "DFW": "Dallas",
    "DEN": "Denver", "SEA": "Seattle", "ATL": "Atlanta", "MIA": "Miami", "BOS": "Boston", "PHX": "Phoenix",
    "IAH": "Houston", "LAS": "Las Vegas", "MCO": "Orlando", "EWR": "Newark", "CLT": "Charlotte",
    "MSP": "Minneapolis", "DTW": "Detroit", "PHL": "Philadelphia", "LGA": "LaGuardia",
}


def num(value: float | int) -> float | int:
    """Canonical money value: integral amounts as int, others rounded to cents."""
    value = round(float(value), 2)
    return int(value) if value.is_integer() else value


@dataclass
class AirlineContext:
    fork: Fork
    user_id: str | None
    # flight_number -> [origin, destination, scheduled_departure, scheduled_arrival]; static schedule data
    routes: dict[str, list[str]] = field(default_factory=dict)

    async def user(self, user_id: str, for_update: bool = False) -> dict:
        if self.user_id is None or user_id.strip() != self.user_id:
            raise ScopeError("Only the authenticated customer's profile is accessible")
        try:
            return await (self.fork.for_update if for_update else self.fork.read)("user", self.user_id)
        except EntityNotFound:
            raise ToolError("User not found")

    async def reservation(self, reservation_id: str, for_update: bool = False) -> dict:
        rid = reservation_id.strip().upper()
        try:
            doc = await (self.fork.for_update if for_update else self.fork.read)("reservation", rid)
        except EntityNotFound:
            raise ToolError(f"Reservation {rid} not found")
        if self.user_id is None or doc["user_id"] != self.user_id:
            raise ScopeError(f"Reservation {rid} does not belong to the authenticated customer")
        return doc

    async def flight(self, flight_number: str, for_update: bool = False) -> dict:
        fn = flight_number.strip().upper()
        try:
            return await (self.fork.for_update if for_update else self.fork.read)("flight", fn)
        except EntityNotFound:
            raise ToolError(f"Flight {fn} not found")

    async def flight_on(self, flight_number: str, date: str, for_update: bool = False) -> tuple[dict, dict]:
        flight = await self.flight(flight_number, for_update)
        if date not in flight["dates"]:
            raise ToolError(f"Flight {flight['flight_number']} not found on date {date}")
        return flight, flight["dates"][date]


# ---------------------------------------------------------------- read tools

async def get_user_details(ctx: AirlineContext, user_id: str) -> dict:
    return await ctx.user(user_id)


async def get_reservation_details(ctx: AirlineContext, reservation_id: str) -> dict:
    return await ctx.reservation(reservation_id)


async def list_all_airports(ctx: AirlineContext) -> dict:
    return AIRPORTS


async def _direct(ctx: AirlineContext, date: str, origin: str | None, destination: str | None,
                  leave_after: str | None = None) -> list[dict]:
    out = []
    for fn, (o, d, dep, arr) in sorted(ctx.routes.items()):
        if (origin and o != origin) or (destination and d != destination) or (leave_after and dep < leave_after):
            continue
        day = (await ctx.flight(fn))["dates"].get(date)
        if not day or day["status"] != "available":
            continue
        out.append({"flight_number": fn, "origin": o, "destination": d, "status": "available",
                    "scheduled_departure_time_est": dep, "scheduled_arrival_time_est": arr,
                    "available_seats": day["available_seats"], "prices": day["prices"], "date": date})
    return out


async def search_direct_flight(ctx: AirlineContext, origin: str, destination: str, date: str) -> list[dict]:
    return await _direct(ctx, date, origin.strip().upper(), destination.strip().upper())


async def search_onestop_flight(ctx: AirlineContext, origin: str, destination: str, date: str) -> list[list[dict]]:
    results = []
    for first in await _direct(ctx, date, origin.strip().upper(), None):
        date2 = f"2024-05-{int(date[-2:]) + 1:02d}" if "+1" in first["scheduled_arrival_time_est"] else date
        for second in await _direct(ctx, date2, first["destination"], destination.strip().upper(),
                                    leave_after=first["scheduled_arrival_time_est"]):
            results.append([first, second])
    return results


async def get_flight_status(ctx: AirlineContext, flight_number: str, date: str) -> str:
    return (await ctx.flight_on(flight_number, date))[1]["status"]


# ---------------------------------------------------------------- write tools

def _payment_for_update(user: dict, payment_id: str, total: float) -> dict | None:
    pm = user["payment_methods"].get(payment_id)
    if pm is None:
        raise ToolError("Payment method not found")
    if pm["source"] == "certificate":
        raise ToolError("Certificate cannot be used to update reservation")
    if pm["source"] == "gift_card" and pm["amount"] < total:
        raise ToolError("Gift card balance is not enough")
    if pm["source"] == "gift_card":
        pm["amount"] = num(pm["amount"] - total)
    return {"payment_id": payment_id, "amount": num(total)} if total != 0 else None


async def book_reservation(ctx: AirlineContext, user_id: str, origin: str, destination: str, flight_type: str,
                           cabin: str, flights: list[dict], passengers: list[dict], payment_methods: list[dict],
                           total_baggages: int, nonfree_baggages: int, insurance: str) -> dict:
    user = await ctx.user(user_id, for_update=True)
    rid = None
    for candidate in ("HATHAT", "HATHAU", "HATHAV"):
        if not await ctx.fork.exists("reservation", candidate):
            rid = candidate
            break
    if rid is None:
        raise ToolError("Too many reservations")
    payments = [{"payment_id": p["payment_id"], "amount": num(p["amount"])} for p in payment_methods]
    reservation = {
        "reservation_id": rid, "user_id": ctx.user_id, "origin": origin, "destination": destination,
        "flight_type": flight_type, "cabin": cabin, "flights": [], "passengers": [dict(p) for p in passengers],
        "payment_history": payments, "created_at": NOW, "total_baggages": total_baggages,
        "nonfree_baggages": nonfree_baggages, "insurance": insurance,
    }
    total = 0
    seat_updates = []
    for info in flights:
        flight, day = await ctx.flight_on(info["flight_number"], info["date"])
        if day["status"] != "available":
            raise ToolError(f"Flight {flight['flight_number']} not available on date {info['date']}")
        if day["available_seats"][cabin] < len(passengers):
            raise ToolError(f"Not enough seats on flight {flight['flight_number']}")
        price = day["prices"][cabin]
        reservation["flights"].append({"origin": flight["origin"], "destination": flight["destination"],
                                       "flight_number": flight["flight_number"], "date": info["date"],
                                       "price": price})
        seat_updates.append((flight["flight_number"], info["date"]))
        total += price * len(passengers)
    if insurance == "yes":
        total += INSURANCE_FEE * len(passengers)
    total += BAG_FEE * nonfree_baggages
    for p in payments:
        pm = user["payment_methods"].get(p["payment_id"])
        if pm is None:
            raise ToolError(f"Payment method {p['payment_id']} not found")
        if pm["source"] in ("gift_card", "certificate") and pm["amount"] < p["amount"]:
            raise ToolError(f"Not enough balance in payment method {p['payment_id']}")
    paid = num(sum(p["amount"] for p in payments))
    if paid != num(total):
        raise ToolError(f"Payment amount does not add up, total price is {num(total)}, but paid {paid}")
    for p in payments:
        pm = user["payment_methods"][p["payment_id"]]
        if pm["source"] == "gift_card":
            pm["amount"] = num(pm["amount"] - p["amount"])
        elif pm["source"] == "certificate":
            user["payment_methods"].pop(p["payment_id"])
    for fn, date in seat_updates:
        _, day = await ctx.flight_on(fn, date, for_update=True)
        day["available_seats"][cabin] -= len(passengers)
    user["reservations"].append(rid)
    return await ctx.fork.create("reservation", rid, reservation)


async def cancel_reservation(ctx: AirlineContext, reservation_id: str) -> dict:
    res = await ctx.reservation(reservation_id, for_update=True)
    if res.get("status") == "cancelled":
        raise ToolError("Reservation is already cancelled")
    res["payment_history"].extend([{"payment_id": p["payment_id"], "amount": num(-p["amount"])}
                                   for p in list(res["payment_history"])])
    res["status"] = "cancelled"
    return res


async def update_reservation_baggages(ctx: AirlineContext, reservation_id: str, total_baggages: int,
                                      nonfree_baggages: int, payment_id: str) -> dict:
    res = await ctx.reservation(reservation_id, for_update=True)
    user = await ctx.user(res["user_id"], for_update=True)
    total = BAG_FEE * max(0, nonfree_baggages - res["nonfree_baggages"])
    payment = _payment_for_update(user, payment_id, total)
    if payment:
        res["payment_history"].append(payment)
    res["total_baggages"], res["nonfree_baggages"] = total_baggages, nonfree_baggages
    return res


async def update_reservation_flights(ctx: AirlineContext, reservation_id: str, cabin: str, flights: list[dict],
                                     payment_id: str) -> dict:
    res = await ctx.reservation(reservation_id, for_update=True)
    user = await ctx.user(res["user_id"], for_update=True)
    n = len(res["passengers"])
    total, new_flights = 0, []
    for info in flights:
        flight = await ctx.flight(info["flight_number"])
        kept = next((f for f in res["flights"] if f["flight_number"] == flight["flight_number"]
                     and f["date"] == info["date"] and cabin == res["cabin"]), None)
        if kept:
            total += kept["price"] * n
            new_flights.append(kept)
            continue
        _, day = await ctx.flight_on(flight["flight_number"], info["date"])
        if day["status"] != "available":
            raise ToolError(f"Flight {flight['flight_number']} not available on date {info['date']}")
        if day["available_seats"][cabin] < n:
            raise ToolError(f"Not enough seats on flight {flight['flight_number']}")
        entry = {"flight_number": flight["flight_number"], "date": info["date"], "price": day["prices"][cabin],
                 "origin": flight["origin"], "destination": flight["destination"]}
        total += entry["price"] * n
        new_flights.append(entry)
    total -= sum(f["price"] for f in res["flights"]) * n
    payment = _payment_for_update(user, payment_id, total)
    if payment:
        res["payment_history"].append(payment)
    res["flights"], res["cabin"] = new_flights, cabin
    return res


async def update_reservation_passengers(ctx: AirlineContext, reservation_id: str, passengers: list[dict]) -> dict:
    res = await ctx.reservation(reservation_id, for_update=True)
    if len(passengers) != len(res["passengers"]):
        raise ToolError("Number of passengers does not match")
    res["passengers"] = [dict(p) for p in passengers]
    return res


async def send_certificate(ctx: AirlineContext, user_id: str, amount: float) -> str:
    user = await ctx.user(user_id, for_update=True)
    for pid in ("certificate_3221322", "certificate_3221323", "certificate_3221324"):
        if pid not in user["payment_methods"]:
            user["payment_methods"][pid] = {"source": "certificate", "id": pid, "amount": num(amount)}
            return f"Certificate {pid} added to user {ctx.user_id} with amount {num(amount)}."
    raise ToolError("Too many certificates")


# ------------------------------------------------------------------ registry

_S = {"type": "string"}
_INT = {"type": "integer", "minimum": 0}
_DATE = {"type": "string"}
_CABIN = {"type": "string", "enum": list(CABINS)}
_FLIGHTS = {"type": "array", "items": {"type": "object", "properties": {"flight_number": _S, "date": _DATE}}}
_PAX = {"type": "array", "items": {"type": "object", "properties": {"first_name": _S, "last_name": _S, "dob": _S}}}
_PAY = {"type": "array", "items": {"type": "object", "properties": {"payment_id": _S, "amount": {"type": "number"}}}}

TOOLS: dict[str, ToolSpec] = {t.name: t for t in [
    ToolSpec("get_user_details", READ, get_user_details, {"user_id": _S},
             "Profile: membership, payment methods with balances, saved passengers, reservation ids."),
    ToolSpec("get_reservation_details", READ, get_reservation_details, {"reservation_id": _S}, "Full reservation."),
    ToolSpec("search_direct_flight", READ, search_direct_flight, {"origin": _S, "destination": _S, "date": _DATE},
             "Bookable direct flights on a date (YYYY-MM-DD), with seats and prices per cabin."),
    ToolSpec("search_onestop_flight", READ, search_onestop_flight, {"origin": _S, "destination": _S, "date": _DATE},
             "Bookable one-stop connections on a date."),
    ToolSpec("get_flight_status", READ, get_flight_status, {"flight_number": _S, "date": _DATE},
             "Status of one flight on one date."),
    ToolSpec("list_all_airports", READ, list_all_airports, {}, "IATA code -> city."),
    ToolSpec("calculate", READ, calculate, {"expression": _S}, "Evaluate an arithmetic expression."),
    ToolSpec("book_reservation", WRITE, book_reservation, {
        "user_id": _S, "origin": _S, "destination": _S,
        "flight_type": {"type": "string", "enum": ["one_way", "round_trip"]}, "cabin": _CABIN,
        "flights": _FLIGHTS, "passengers": _PAX, "payment_methods": _PAY,
        "total_baggages": _INT, "nonfree_baggages": _INT, "insurance": {"type": "string", "enum": ["yes", "no"]}},
        "Book a new reservation. Payments must add up exactly to: sum(price per passenger per flight) "
        "+ $30 x passengers if insured + $50 x nonfree bags."),
    ToolSpec("cancel_reservation", WRITE, cancel_reservation, {"reservation_id": _S},
             "Cancel the whole reservation; every payment is refunded to its original method."),
    ToolSpec("update_reservation_baggages", WRITE, update_reservation_baggages,
             {"reservation_id": _S, "total_baggages": _INT, "nonfree_baggages": _INT, "payment_id": _S},
             "Set the bag counts; $50 per added nonfree bag is charged to payment_id."),
    ToolSpec("update_reservation_flights", WRITE, update_reservation_flights,
             {"reservation_id": _S, "cabin": _CABIN, "flights": _FLIGHTS, "payment_id": _S},
             "Replace the reservation's flights and/or cabin. List ALL flights of the reservation, kept and new. "
             "The price difference is charged or refunded to payment_id."),
    ToolSpec("update_reservation_passengers", WRITE, update_reservation_passengers,
             {"reservation_id": _S, "passengers": _PAX}, "Replace passenger details; the count cannot change."),
    ToolSpec("send_certificate", WRITE, send_certificate, {"user_id": _S, "amount": {"type": "number"}},
             "Issue a travel certificate to the customer as compensation."),
]}


async def run_tool(ctx: AirlineContext, name: str, args: Any) -> Any:
    return await run_registered(TOOLS, ctx, name, args)
