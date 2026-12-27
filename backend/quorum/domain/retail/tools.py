"""Retail operations tools, executed against a Fork.

The business semantics (status preconditions, refund rules, gift-card
balances) follow the retail domain of tau2-bench (Sierra Research, MIT
License) so results can be scored against that benchmark's ground truth. This
module is an independent async implementation over Quorum's copy-on-write
store. It adds what a production deployment needs and the benchmark does not
have:

* **Scope enforcement**: every tool is bound to the customer that the
  deterministic authenticator verified. A model that is talked into touching
  another customer's order gets a PermissionError, whatever it was told.
* **Typed registry**: each tool declares READ/WRITE, a JSON schema, and an
  argument validator, so the orchestrator can refuse malformed or unknown
  calls before execution.

One deliberate divergence: tau2's ``modify_pending_order_items`` sets every
modified item's price from the *last* variant in the loop. Here each item gets
its own variant's price. Ground truth is produced by replaying the
benchmark's expected actions through this same implementation, so scoring
stays self-consistent.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from quorum.store import EntityNotFound, Fork

READ, WRITE = "read", "write"
ALLOWED_CANCEL_REASONS = {"no longer needed", "ordered by mistake"}


class ToolError(ValueError):
    """A business-rule rejection, reported back to the agent as data."""


class ScopeError(PermissionError):
    """Attempt to read or modify data outside the authenticated customer."""


@dataclass
class ToolContext:
    fork: Fork
    user_id: str | None  # authenticated customer; None until authenticated
    product_index: dict[str, str] = field(default_factory=dict)  # item_id -> product_id

    # ---------- scoped accessors ----------
    async def order(self, order_id: str, for_update: bool = False) -> dict:
        try:
            doc = await (self.fork.for_update if for_update else self.fork.read)("order", order_id)
        except EntityNotFound:
            raise ToolError("Order not found")
        if self.user_id is None or doc["user_id"] != self.user_id:
            raise ScopeError(f"Order {order_id} does not belong to the authenticated customer")
        return doc

    async def user(self, user_id: str, for_update: bool = False) -> dict:
        if self.user_id is None or user_id != self.user_id:
            raise ScopeError("Only the authenticated customer's profile is accessible")
        try:
            return await (self.fork.for_update if for_update else self.fork.read)("user", user_id)
        except EntityNotFound:
            raise ToolError("User not found")

    async def product(self, product_id: str) -> dict:
        try:
            return await self.fork.read("product", product_id)
        except EntityNotFound:
            raise ToolError("Product not found")

    async def variant(self, product_id: str, item_id: str) -> dict:
        product = await self.product(product_id)
        if item_id not in product["variants"]:
            raise ToolError("Variant not found")
        return product["variants"][item_id]


# ---------------------------------------------------------------- read tools

async def get_user_details(ctx: ToolContext, user_id: str) -> dict:
    return await ctx.user(user_id)


async def get_order_details(ctx: ToolContext, order_id: str) -> dict:
    return await ctx.order(order_id)


async def get_product_details(ctx: ToolContext, product_id: str) -> dict:
    return await ctx.product(product_id)


async def get_item_details(ctx: ToolContext, item_id: str) -> dict:
    product_id = ctx.product_index.get(item_id)
    if product_id is None:
        raise ToolError("Item not found")
    return (await ctx.product(product_id))["variants"][item_id]


async def list_all_product_types(ctx: ToolContext) -> dict:
    names: dict[str, str] = {}
    for product_id in sorted(set(ctx.product_index.values())):
        names[(await ctx.product(product_id))["name"]] = product_id
    return dict(sorted(names.items()))


async def calculate(ctx: ToolContext, expression: str) -> str:
    if not expression or not all(c in "0123456789+-*/(). " for c in expression):
        raise ToolError("Invalid characters in expression")
    try:
        return str(round(float(eval(expression, {"__builtins__": None}, {})), 2))  # noqa: S307 - charset-restricted
    except Exception as exc:  # syntax error, division by zero
        raise ToolError(f"Invalid expression: {exc}")


# --------------------------------------------------------------- write tools

def _gift(user: dict, payment_id: str) -> dict | None:
    pm = user["payment_methods"].get(payment_id)
    if pm is None:
        raise ToolError("Payment method not found")
    return pm if pm.get("source") == "gift_card" else None


def _check_item_counts(order: dict, item_ids: list[str]) -> None:
    existing = [i["item_id"] for i in order["items"]]
    for item_id in item_ids:
        if item_ids.count(item_id) > existing.count(item_id):
            raise ToolError(f"Item {item_id} not found in order (or requested too many times)")


async def cancel_pending_order(ctx: ToolContext, order_id: str, reason: str) -> dict:
    order = await ctx.order(order_id, for_update=True)
    if order["status"] != "pending":
        raise ToolError("Non-pending order cannot be cancelled")
    if reason not in ALLOWED_CANCEL_REASONS:
        raise ToolError("Invalid reason; must be 'no longer needed' or 'ordered by mistake'")
    user = await ctx.user(order["user_id"], for_update=True)
    refunds = []
    for payment in order["payment_history"]:
        refunds.append({"transaction_type": "refund", "amount": payment["amount"],
                        "payment_method_id": payment["payment_method_id"]})
        gift = _gift(user, payment["payment_method_id"])
        if gift is not None:
            gift["balance"] = round(gift["balance"] + payment["amount"], 2)
    order["status"] = "cancelled"
    order["cancel_reason"] = reason
    order["payment_history"].extend(refunds)
    return order


async def exchange_delivered_order_items(ctx: ToolContext, order_id: str, item_ids: list[str],
                                         new_item_ids: list[str], payment_method_id: str) -> dict:
    order = await ctx.order(order_id, for_update=True)
    if order["status"] != "delivered":
        raise ToolError("Non-delivered order cannot be exchanged")
    _check_item_counts(order, item_ids)
    if len(item_ids) != len(new_item_ids):
        raise ToolError("The number of items to be exchanged should match")
    diff = 0.0
    for old_id, new_id in zip(item_ids, new_item_ids):
        item = next(i for i in order["items"] if i["item_id"] == old_id)
        variant = await ctx.variant(item["product_id"], new_id)
        if not variant["available"]:
            raise ToolError(f"New item {new_id} not found or available")
        diff += variant["price"] - item["price"]
    diff = round(diff, 2)
    user = await ctx.user(order["user_id"])
    gift = _gift(user, payment_method_id)
    if gift is not None and gift["balance"] < diff:
        raise ToolError("Insufficient gift card balance to pay for the price difference")
    order["status"] = "exchange requested"
    order["exchange_items"] = sorted(item_ids)
    order["exchange_new_items"] = sorted(new_item_ids)
    order["exchange_payment_method_id"] = payment_method_id
    order["exchange_price_difference"] = diff
    return order


async def modify_pending_order_address(ctx: ToolContext, order_id: str, address1: str, address2: str,
                                       city: str, state: str, country: str, zip: str) -> dict:
    order = await ctx.order(order_id, for_update=True)
    if "pending" not in order["status"]:
        raise ToolError("Non-pending order cannot be modified")
    order["address"] = {"address1": address1, "address2": address2, "city": city,
                        "country": country, "state": state, "zip": zip}
    return order


async def modify_pending_order_items(ctx: ToolContext, order_id: str, item_ids: list[str],
                                     new_item_ids: list[str], payment_method_id: str) -> dict:
    order = await ctx.order(order_id, for_update=True)
    if order["status"] != "pending":
        raise ToolError("Non-pending order cannot be modified")
    _check_item_counts(order, item_ids)
    if len(item_ids) != len(new_item_ids):
        raise ToolError("The number of items to be exchanged should match")
    diff, variants = 0.0, []
    for old_id, new_id in zip(item_ids, new_item_ids):
        if old_id == new_id:
            raise ToolError("The new item id should be different from the old item id")
        item = next(i for i in order["items"] if i["item_id"] == old_id)
        variant = await ctx.variant(item["product_id"], new_id)
        if not variant["available"]:
            raise ToolError(f"New item {new_id} not found or available")
        diff += variant["price"] - item["price"]
        variants.append(variant)
    diff = round(diff, 2)
    user = await ctx.user(order["user_id"], for_update=True)
    gift = _gift(user, payment_method_id)
    if gift is not None and gift["balance"] < diff:
        raise ToolError("Insufficient gift card balance to pay for the new item")
    order["payment_history"].append({"transaction_type": "payment" if diff > 0 else "refund",
                                     "amount": abs(diff), "payment_method_id": payment_method_id})
    if gift is not None:
        gift["balance"] = round(gift["balance"] - diff, 2)
    for old_id, variant in zip(item_ids, variants):
        item = next(i for i in order["items"] if i["item_id"] == old_id)
        item["item_id"], item["price"], item["options"] = variant["item_id"], variant["price"], variant["options"]
    order["status"] = "pending (item modified)"
    return order


async def modify_pending_order_payment(ctx: ToolContext, order_id: str, payment_method_id: str) -> dict:
    order = await ctx.order(order_id, for_update=True)
    if "pending" not in order["status"]:
        raise ToolError("Non-pending order cannot be modified")
    user = await ctx.user(order["user_id"], for_update=True)
    new_gift = _gift(user, payment_method_id)
    history = order["payment_history"]
    if len(history) != 1 or history[0]["transaction_type"] != "payment":
        raise ToolError("There should be exactly one payment for a pending order")
    old_id = history[0]["payment_method_id"]
    if old_id == payment_method_id:
        raise ToolError("The new payment method should be different from the current one")
    amount = history[0]["amount"]
    if new_gift is not None and new_gift["balance"] < amount:
        raise ToolError("Insufficient gift card balance to pay for the order")
    history.extend([
        {"transaction_type": "payment", "amount": amount, "payment_method_id": payment_method_id},
        {"transaction_type": "refund", "amount": amount, "payment_method_id": old_id},
    ])
    if new_gift is not None:
        new_gift["balance"] = round(new_gift["balance"] - amount, 2)
    old_gift = _gift(user, old_id)
    if old_gift is not None:
        old_gift["balance"] = round(old_gift["balance"] + amount, 2)
    return order


async def modify_user_address(ctx: ToolContext, user_id: str, address1: str, address2: str,
                              city: str, state: str, country: str, zip: str) -> dict:
    user = await ctx.user(user_id, for_update=True)
    user["address"] = {"address1": address1, "address2": address2, "city": city,
                       "country": country, "state": state, "zip": zip}
    return user


async def return_delivered_order_items(ctx: ToolContext, order_id: str, item_ids: list[str],
                                       payment_method_id: str) -> dict:
    order = await ctx.order(order_id, for_update=True)
    if order["status"] != "delivered":
        raise ToolError("Non-delivered order cannot be returned")
    user = await ctx.user(order["user_id"])
    gift = _gift(user, payment_method_id)
    if gift is None and payment_method_id != order["payment_history"][0]["payment_method_id"]:
        raise ToolError("Refund must go to the original payment method or a gift card")
    _check_item_counts(order, item_ids)
    order["status"] = "return requested"
    order["return_items"] = sorted(item_ids)
    order["return_payment_method_id"] = payment_method_id
    return order


# ------------------------------------------------------------------ registry

_STR = {"type": "string"}
_STRS = {"type": "array", "items": {"type": "string"}}
_ADDR = {k: _STR for k in ("address1", "address2", "city", "state", "country", "zip")}


@dataclass(frozen=True)
class ToolSpec:
    name: str
    kind: str
    fn: Callable[..., Awaitable[Any]]
    params: dict[str, dict]
    description: str

    def validate(self, args: Any) -> dict:
        if not isinstance(args, dict):
            raise ToolError(f"{self.name}: arguments must be an object")
        unknown = set(args) - set(self.params)
        missing = set(self.params) - set(args)
        if unknown or missing:
            raise ToolError(f"{self.name}: missing {sorted(missing)} unknown {sorted(unknown)}")
        for key, schema in self.params.items():
            value = args[key]
            if schema["type"] == "string" and not isinstance(value, str):
                raise ToolError(f"{self.name}.{key} must be a string")
            if schema["type"] == "array" and not (isinstance(value, list) and all(isinstance(v, str) for v in value)):
                raise ToolError(f"{self.name}.{key} must be a list of strings")
        return args

    def signature(self) -> str:
        args = ", ".join(f"{k}: {'list[str]' if v['type'] == 'array' else 'str'}" for k, v in self.params.items())
        return f"{self.name}({args}) [{self.kind}] - {self.description}"


TOOLS: dict[str, ToolSpec] = {t.name: t for t in [
    ToolSpec("get_user_details", READ, get_user_details, {"user_id": _STR}, "Profile, payment methods (with gift card balances) and order ids."),
    ToolSpec("get_order_details", READ, get_order_details, {"order_id": _STR}, "Full order: status, items, address, payment history."),
    ToolSpec("get_product_details", READ, get_product_details, {"product_id": _STR}, "All variants of a product with options, price, availability."),
    ToolSpec("get_item_details", READ, get_item_details, {"item_id": _STR}, "One variant by item id."),
    ToolSpec("list_all_product_types", READ, list_all_product_types, {}, "Map of product name to product id (50 products)."),
    ToolSpec("calculate", READ, calculate, {"expression": _STR}, "Evaluate an arithmetic expression."),
    ToolSpec("cancel_pending_order", WRITE, cancel_pending_order, {"order_id": _STR, "reason": _STR},
             "Cancel a 'pending' order; reason must be 'no longer needed' or 'ordered by mistake'. Refunds all payments."),
    ToolSpec("modify_pending_order_address", WRITE, modify_pending_order_address, {"order_id": _STR, **_ADDR},
             "Change shipping address of a pending order."),
    ToolSpec("modify_pending_order_items", WRITE, modify_pending_order_items,
             {"order_id": _STR, "item_ids": _STRS, "new_item_ids": _STRS, "payment_method_id": _STR},
             "Swap items of a 'pending' order for other available variants of the SAME product. Callable once per order; include every item in one call."),
    ToolSpec("modify_pending_order_payment", WRITE, modify_pending_order_payment, {"order_id": _STR, "payment_method_id": _STR},
             "Switch the single payment of a pending order to a different method of the customer."),
    ToolSpec("modify_user_address", WRITE, modify_user_address, {"user_id": _STR, **_ADDR},
             "Change the customer's default address."),
    ToolSpec("return_delivered_order_items", WRITE, return_delivered_order_items,
             {"order_id": _STR, "item_ids": _STRS, "payment_method_id": _STR},
             "Request return of items of a 'delivered' order; refund to original payment method or a gift card."),
    ToolSpec("exchange_delivered_order_items", WRITE, exchange_delivered_order_items,
             {"order_id": _STR, "item_ids": _STRS, "new_item_ids": _STRS, "payment_method_id": _STR},
             "Exchange items of a 'delivered' order for available variants of the SAME product. Callable once per order; include every item in one call."),
]}


async def run_tool(ctx: ToolContext, name: str, args: Any) -> Any:
    spec = TOOLS.get(name)
    if spec is None:
        raise ToolError(f"Unknown tool '{name}'")
    return await spec.fn(ctx, **spec.validate(args))


def compact_json(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"), sort_keys=True)
