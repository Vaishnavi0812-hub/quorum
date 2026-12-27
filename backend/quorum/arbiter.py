"""The arbiter: a deterministic commit decision over independent resolutions.

There is no LLM in this step. The arbiter:

1. groups resolver outcomes by the fingerprint of their canonical state diff
   (``no_action`` votes for the empty diff; escalations and failures abstain);
2. applies the quorum rule: the leading cluster must have at least ``k`` votes,
   be strictly larger than every other cluster, and in ``unanimous`` mode
   be the only cluster;
3. runs the net-effect policy invariants on the winning fork;
4. applies the risk tier: consensus on a change that moves more money than
   ``auto_commit_limit`` still requires human approval (damage confinement);
5. for anything it will not commit, computes the exact divergence between the
   competing diffs: the fields where the candidates disagree. A human can then
   resolve it in seconds instead of re-reading the whole ticket.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass

from quorum.agents import ResolverOutcome
from quorum.domain.base import Domain
from quorum.store import EMPTY_FINGERPRINT


@dataclass
class QuorumPolicy:
    k: int = 2
    mode: str = "majority"  # majority | unanimous
    auto_commit_limit: float = 1000.0


def _leaf_set(diff: list[dict]) -> dict[str, object]:
    return {f"{d['kind']}:{d['id']}{c['path']}": c["after"] for d in diff for c in d["changes"]}


def divergence(candidates: list[dict]) -> list[dict]:
    """Fields on which the candidate diffs disagree, with each candidate's value."""
    leaves = [_leaf_set(c["diff"]) for c in candidates]
    keys = sorted(set().union(*leaves)) if leaves else []
    out = []
    for key in keys:
        values = [lv.get(key, "(unchanged)") for lv in leaves]
        if len({repr(v) for v in values}) > 1:
            out.append({"field": key, "values": {c["fingerprint"]: v for c, v in zip(candidates, values)}})
    return out


def decide(outcomes: list[ResolverOutcome], user_id: str | None, policy: QuorumPolicy, domain: Domain) -> dict:
    clusters: dict[str, list[ResolverOutcome]] = defaultdict(list)
    abstained = []
    for o in outcomes:
        fp = o.fingerprint
        (clusters[fp].append(o) if fp else abstained.append(o))
    ranked = sorted(clusters.items(), key=lambda kv: (-len(kv[1]), kv[0]))
    cluster_view = [{
        "fingerprint": fp, "votes": len(members), "slots": [m.slot for m in members],
        "providers": sorted({m.provider for m in members}),
        "kind": "no_change" if fp == EMPTY_FINGERPRINT else "change",
        "diff": members[0].diff(), "plan": members[0].plan,
        "money_moved": domain.money_moved(members[0].fork) if members[0].fork else 0.0,
    } for fp, members in ranked]
    base = {"clusters": cluster_view,
            "abstained": [{"slot": o.slot, "provider": o.provider, "status": o.status,
                           "reason": o.rationale or o.error} for o in abstained],
            "policy": {"k": policy.k, "mode": policy.mode, "auto_commit_limit": policy.auto_commit_limit},
            "voters": sum(len(m) for _, m in ranked)}

    if not ranked:
        return {**base, "outcome": "escalate", "reason": "no resolver produced a usable resolution", "winner": None,
                "divergence": []}
    top_fp, top = ranked[0]
    runner_up = len(ranked[1][1]) if len(ranked) > 1 else 0
    quorum_met = len(top) >= policy.k and len(top) > runner_up and (policy.mode != "unanimous" or len(ranked) == 1)
    if not quorum_met:
        why = (f"no quorum: leading resolution has {len(top)} vote(s), needs {policy.k}"
               + (" and a strict majority" if runner_up == len(top) else "")
               + ("; unanimity required" if policy.mode == "unanimous" and len(ranked) > 1 else ""))
        return {**base, "outcome": "escalate", "reason": why, "winner": None,
                "divergence": divergence(cluster_view)}

    winner = top[0]
    if top_fp == EMPTY_FINGERPRINT:
        return {**base, "outcome": "no_action", "reason": f"{len(top)} resolvers agree nothing should change",
                "winner": top_fp, "winner_slot": winner.slot, "divergence": []}

    invariants = domain.check_all(winner.fork, user_id)
    failed = [i for i in invariants if not i["passed"]]
    if failed:
        return {**base, "outcome": "blocked", "reason": "consensus reached but policy invariants failed: "
                + "; ".join(v for i in failed for v in i["violations"]),
                "winner": top_fp, "winner_slot": winner.slot, "invariants": invariants,
                "divergence": divergence(cluster_view) if len(ranked) > 1 else []}
    moved = domain.money_moved(winner.fork)
    if moved > policy.auto_commit_limit:
        return {**base, "outcome": "approval_required",
                "reason": f"consensus reached; ${moved:.2f} exceeds the auto-commit limit of ${policy.auto_commit_limit:.2f}",
                "winner": top_fp, "winner_slot": winner.slot, "invariants": invariants, "divergence": []}
    return {**base, "outcome": "commit", "reason": f"{len(top)} of {base['voters']} voting resolvers converged on the "
            f"same state change; all invariants passed", "winner": top_fp, "winner_slot": winner.slot,
            "invariants": invariants, "divergence": []}
