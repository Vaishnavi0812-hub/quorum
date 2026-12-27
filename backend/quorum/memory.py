"""Precedent memory: operator decisions on escalated tickets, reused as advisory context.

When the resolvers disagree and a human decides, that decision and the
operator's note are stored per workspace. Later resolvers working on similar
tickets get the top matches, so the cases that once needed a human converge
more often over time. Retrieval is BM25 over the intake summary and requests:
it is dependency-free, deterministic and explainable, and precedent volume
per workspace is small enough that a vector store would add infrastructure
without adding value.
"""

from __future__ import annotations

import math
import re
import time
from collections import Counter

import sqlalchemy as sa

from quorum.db import Database, dumps, new_id, precedents

_TOKEN = re.compile(r"[a-z0-9]+")
_STOP = set("a an the to and or of for in on my i me is it be with want you your please this that".split())


def tokens(text: str) -> list[str]:
    return [t for t in _TOKEN.findall(text.lower()) if t not in _STOP and len(t) > 1]


def bm25_rank(query: str, docs: list[str], k1: float = 1.4, b: float = 0.75) -> list[tuple[int, float]]:
    q = tokens(query)
    toks = [tokens(d) for d in docs]
    if not toks or not q:
        return []
    avgdl = sum(len(t) for t in toks) / len(toks) or 1.0
    df = Counter(term for t in toks for term in set(t))
    n = len(toks)
    scores = []
    for i, t in enumerate(toks):
        tf = Counter(t)
        s = 0.0
        for term in q:
            if term not in tf:
                continue
            idf = math.log(1 + (n - df[term] + 0.5) / (df[term] + 0.5))
            s += idf * tf[term] * (k1 + 1) / (tf[term] + k1 * (1 - b + b * len(t) / avgdl))
        if s > 0:
            scores.append((i, s))
    return sorted(scores, key=lambda x: -x[1])


class PrecedentMemory:
    def __init__(self, db: Database, workspace: str):
        self.db, self.workspace = db, workspace

    async def add(self, ticket_id: str, summary: str, decision: str, note: str | None, plan: list | None) -> str:
        pid = new_id("prec")
        async with self.db.engine.begin() as conn:
            await conn.execute(precedents.insert().values(
                id=pid, workspace=self.workspace, ticket_id=ticket_id, summary=summary[:2000],
                decision=decision, note=(note or "")[:2000], plan=dumps(plan or []), created_at=time.time()))
        return pid

    async def all(self) -> list[dict]:
        async with self.db.engine.connect() as conn:
            rows = (await conn.execute(sa.select(precedents).where(precedents.c.workspace == self.workspace)
                                       .order_by(precedents.c.created_at.desc()).limit(500))).mappings().all()
        return [dict(r) for r in rows]

    async def search(self, query: str, k: int = 2, min_score: float = 0.5) -> list[dict]:
        rows = await self.all()
        ranked = bm25_rank(query, [r["summary"] for r in rows])
        return [{"summary": rows[i]["summary"], "decision": rows[i]["decision"], "note": rows[i]["note"],
                 "score": round(s, 2), "id": rows[i]["id"]} for i, s in ranked[:k] if s >= min_score]
