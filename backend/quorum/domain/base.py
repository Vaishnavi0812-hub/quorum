"""The contract a business domain implements to run on the Quorum engine.

The engine (intake, forks, resolvers, arbiter, commit, operator replay) is
domain-agnostic. A domain supplies what is specific to one line of business:

* its typed tools and the scoped context they run in,
* its net-effect invariants and its risk signal (money moved),
* deterministic authentication and context assembly,
* the ticket-mode policy and intake instructions the agents receive,
* how its benchmark data maps onto entity kinds.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable

from pydantic import BaseModel, Field

from quorum.domain.toolkit import ToolSpec, run_registered
from quorum.store import Fork, Repository

DATA_ROOT = Path(__file__).resolve().parents[3] / "data"


class IntakeResult(BaseModel):
    email: str | None = None
    first_name: str | None = None
    last_name: str | None = None
    zip: str | None = None
    user_id: str | None = None
    order_ids: list[str] = Field(default_factory=list)
    reference_ids: list[str] = Field(default_factory=list)
    requests: list[str] = Field(default_factory=list)
    summary: str = ""
    suspicious: bool = False
    suspicion_reason: str | None = None


@dataclass
class AuthResult:
    user_id: str | None
    method: str
    detail: str


@dataclass(frozen=True)
class Invariant:
    code: str
    title: str
    check: Callable[[Fork, str | None], list[str]]


def run_invariants(invariants: list[Invariant], fork: Fork, user_id: str | None) -> list[dict]:
    results = []
    for inv in invariants:
        violations = inv.check(fork, user_id)
        results.append({"code": inv.code, "title": inv.title, "passed": not violations, "violations": violations})
    return results


@dataclass(frozen=True)
class Domain:
    name: str                      # url-safe id, also the default workspace suffix
    title: str                     # shown in the UI
    business: str                  # "airline operations back-office", used in agent instructions
    data_dir: Path
    kinds: dict[str, str]          # db.json top-level key -> entity kind
    tools: dict[str, ToolSpec]
    make_ctx: Callable[[Fork, str | None, dict], Any]
    invariants: list[Invariant]
    money_moved: Callable[[Fork], float]
    authenticate: Callable[[Repository, IntakeResult], Awaitable[AuthResult]]
    build_context: Callable[[Fork, str], Awaitable[dict]]
    build_index: Callable[[Repository], Awaitable[dict]]
    intake_system: str
    ticket_policy: str
    resolver_rules: str            # domain-specific lines appended to the generic resolver rules
    entity_examples: dict[str, str] = field(default_factory=dict)  # kind -> example id, for the UI
    # Loads (read-only) whatever the invariants need to see; runs before every invariant check.
    prepare: Callable[[Fork, str | None], Awaitable[None]] | None = None

    async def run_tool(self, ctx: Any, name: str, args: Any) -> Any:
        return await run_registered(self.tools, ctx, name, args)

    def check_all(self, fork: Fork, user_id: str | None) -> list[dict]:
        return run_invariants(self.invariants, fork, user_id)

    async def prepare_fork(self, fork: Fork, user_id: str | None) -> None:
        if self.prepare is not None:
            await self.prepare(fork, user_id)
