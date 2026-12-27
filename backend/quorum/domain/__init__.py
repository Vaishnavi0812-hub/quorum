"""Business domains that run on the Quorum engine."""

from __future__ import annotations

from quorum.domain.base import Domain


def domains() -> dict[str, Domain]:
    from quorum.domain.airline.domain import AIRLINE
    from quorum.domain.retail.domain import RETAIL
    return {d.name: d for d in (RETAIL, AIRLINE)}


def get_domain(name: str) -> Domain:
    found = domains().get(name)
    if found is None:
        raise KeyError(f"unknown domain '{name}'")
    return found
