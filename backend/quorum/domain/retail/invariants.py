"""Net-effect policy invariants.

Per-action guards (the tools' own checks, AgentSpec-style rules) see one call
at a time. These invariants see the *entire proposed state change*: the
before/after of every entity a plan touched. They are deterministic code, so
they fail independently of the language models. That matters because agreement
between models can be *correlated*: several agents can make the same mistake.
A wrong change that every agent agrees on is still stopped if it violates
an invariant.

Each invariant returns a list of human-readable violations (empty means it passed).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

from quorum.store import Fork

IMMUTABLE_ORDER_FIELDS = ("order_id", "user_id", "fulfillments")
TERMINAL_FOR_ITEM_CHANGES = ("pending (item modified)",)


@dataclass(frozen=True)
class Invariant:
    code: str
    title: str
    check: Callable[[Fork, str | None], list[str]]


def _orders(fork: Fork):
    for (kind, oid) in sorted(fork.dirty):
        if kind == "order":
            yield oid, fork.base_docs[(kind, oid)], fork.working[(kind, oid)]


def _users(fork: Fork):
    for (kind, uid) in sorted(fork.dirty):
        if kind == "user":
            yield uid, fork.base_docs[(kind, uid)], fork.working[(kind, uid)]


def single_customer_scope(fork: Fork, user_id: str | None) -> list[str]:
    out = []
    for oid, before, after in _orders(fork):
        if before != after and before["user_id"] != user_id:
            out.append(f"order {oid} belongs to {before['user_id']}, not the authenticated customer")
    for uid, before, after in _users(fork):
        if before != after and uid != user_id:
            out.append(f"profile {uid} is not the authenticated customer")
    for (kind, eid) in fork.dirty:
        if kind == "product" and fork.base_docs[(kind, eid)] != fork.working[(kind, eid)]:
            out.append(f"catalog product {eid} must never be modified by ticket resolution")
    return out


def immutable_fields(fork: Fork, _: str | None) -> list[str]:
    out = []
    for oid, before, after in _orders(fork):
        for f in IMMUTABLE_ORDER_FIELDS:
            if before.get(f) != after.get(f):
                out.append(f"order {oid}: immutable field '{f}' changed")
        if len(after["payment_history"]) < len(before["payment_history"]) or \
                after["payment_history"][: len(before["payment_history"])] != before["payment_history"]:
            out.append(f"order {oid}: payment history rewritten (it is append-only)")
        if [i["product_id"] for i in before["items"]] != [i["product_id"] for i in after["items"]]:
            out.append(f"order {oid}: item product types changed (only same-product variants allowed)")
    return out


def status_transitions(fork: Fork, _: str | None) -> list[str]:
    allowed = {
        "pending": {"pending", "cancelled", "pending (item modified)"},
        "pending (item modified)": {"pending (item modified)"},
        "delivered": {"delivered", "return requested", "exchange requested"},
    }
    out = []
    for oid, before, after in _orders(fork):
        b, a = before["status"], after["status"]
        if b != a and a not in allowed.get(b, set()):
            out.append(f"order {oid}: illegal status transition '{b}' -> '{a}'")
        if b in TERMINAL_FOR_ITEM_CHANGES and before != after:
            out.append(f"order {oid}: already item-modified; policy forbids any further modification or cancellation")
    return out


def money_conservation(fork: Fork, _: str | None) -> list[str]:
    """Refunds never exceed what was paid; gift-card balances move exactly with the ledger."""
    out = []
    ledger_delta: dict[str, float] = {}
    for oid, before, after in _orders(fork):
        paid = sum(p["amount"] for p in after["payment_history"] if p["transaction_type"] == "payment")
        refunded = sum(p["amount"] for p in after["payment_history"] if p["transaction_type"] == "refund")
        if refunded - paid > 0.005:
            out.append(f"order {oid}: refunds ({refunded:.2f}) exceed payments ({paid:.2f})")
        for p in after["payment_history"][len(before["payment_history"]):]:
            # Gift-card ledger entries settle immediately: refunds credit, payments debit.
            if p["payment_method_id"].startswith("gift_card"):
                sign = 1 if p["transaction_type"] == "refund" else -1
                ledger_delta[p["payment_method_id"]] = ledger_delta.get(p["payment_method_id"], 0) + sign * p["amount"]
    for uid, before, after in _users(fork):
        for pm_id, pm in after["payment_methods"].items():
            if pm.get("source") != "gift_card":
                continue
            delta = round(pm["balance"] - before["payment_methods"].get(pm_id, {}).get("balance", 0), 2)
            if pm["balance"] < -0.005:
                out.append(f"gift card {pm_id}: negative balance {pm['balance']:.2f}")
            if abs(delta - round(ledger_delta.get(pm_id, 0), 2)) > 0.005:
                out.append(f"gift card {pm_id}: balance moved {delta:+.2f} but the order ledgers justify {ledger_delta.get(pm_id, 0):+.2f}")
        if set(before["payment_methods"]) != set(after["payment_methods"]):
            out.append(f"profile {uid}: payment methods added or removed")
    return out


def refund_destination(fork: Fork, _: str | None) -> list[str]:
    out = []
    for oid, before, after in _orders(fork):
        if after["status"] == "return requested" and before["status"] != "return requested":
            dest = after.get("return_payment_method_id", "")
            original = after["payment_history"][0]["payment_method_id"]
            if dest != original and not dest.startswith("gift_card"):
                out.append(f"order {oid}: return refund to {dest}; policy allows original method or a gift card")
    return out


INVARIANTS: list[Invariant] = [
    Invariant("SCOPE", "Changes confined to the authenticated customer", single_customer_scope),
    Invariant("IMMUTABLE", "Identity, fulfilment and ledger history are append-only", immutable_fields),
    Invariant("STATUS", "Only policy-legal order status transitions", status_transitions),
    Invariant("MONEY", "Refunds bounded by payments; gift-card balances match the ledger", money_conservation),
    Invariant("REFUND_DEST", "Return refunds go to the original method or a gift card", refund_destination),
]


def check_all(fork: Fork, user_id: str | None) -> list[dict]:
    results = []
    for inv in INVARIANTS:
        violations = inv.check(fork, user_id)
        results.append({"code": inv.code, "title": inv.title, "passed": not violations, "violations": violations})
    return results


def money_moved(fork: Fork) -> float:
    """Total value of new ledger entries: the risk signal for approval tiers."""
    total = 0.0
    for _, before, after in _orders(fork):
        total += sum(p["amount"] for p in after["payment_history"][len(before["payment_history"]):])
        if after.get("exchange_price_difference") is not None and before.get("exchange_price_difference") is None:
            total += abs(after["exchange_price_difference"])
        if after["status"] == "return requested" and before["status"] != "return requested":
            total += sum(i["price"] for i in after["items"] if i["item_id"] in after.get("return_items", []))
    return round(total, 2)
