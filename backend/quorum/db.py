"""Persistence: SQLAlchemy Core over SQLite (local) or Postgres (production).

Business entities are stored as versioned JSON documents. The commit path is
the only writer of entities. It validates, inside one transaction, that every
entity the winning fork read or wrote still has the version the fork saw
(serializable optimistic concurrency), then applies the write set and bumps
versions. The ticket id doubles as an idempotency key: a second commit for
the same ticket is a no-op that returns the first commit.
"""

from __future__ import annotations

import json
import os
import time
import uuid
from pathlib import Path
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from quorum.store import Key

metadata = sa.MetaData()

entities = sa.Table(
    "entities", metadata,
    sa.Column("workspace", sa.String(64), primary_key=True),
    sa.Column("kind", sa.String(32), primary_key=True),
    sa.Column("id", sa.String(128), primary_key=True),
    sa.Column("doc", sa.Text, nullable=False),
    sa.Column("version", sa.Integer, nullable=False, default=1),
    sa.Column("email", sa.String(256), index=True),
    sa.Column("name_zip", sa.String(256), index=True),
)

tickets = sa.Table(
    "tickets", metadata,
    sa.Column("id", sa.String(40), primary_key=True),
    sa.Column("workspace", sa.String(64), index=True, nullable=False),
    sa.Column("idempotency_key", sa.String(128)),
    sa.Column("text", sa.Text, nullable=False),
    sa.Column("channel", sa.String(32), default="web"),
    sa.Column("status", sa.String(32), nullable=False, index=True),
    sa.Column("user_id", sa.String(128)),
    sa.Column("intake", sa.Text),
    sa.Column("decision", sa.Text),
    sa.Column("reply", sa.Text),
    sa.Column("error", sa.Text),
    sa.Column("attempts", sa.Integer, default=0),
    sa.Column("created_at", sa.Float, nullable=False),
    sa.Column("updated_at", sa.Float, nullable=False),
    sa.UniqueConstraint("workspace", "idempotency_key", name="uq_ticket_idem"),
)

runs = sa.Table(
    "runs", metadata,
    sa.Column("id", sa.String(40), primary_key=True),
    sa.Column("ticket_id", sa.String(40), index=True, nullable=False),
    sa.Column("slot", sa.Integer, nullable=False),
    sa.Column("provider", sa.String(32)),
    sa.Column("model", sa.String(128)),
    sa.Column("status", sa.String(24), nullable=False),
    sa.Column("fingerprint", sa.String(32)),
    sa.Column("diff", sa.Text),
    sa.Column("plan", sa.Text),
    sa.Column("reply", sa.Text),
    sa.Column("rationale", sa.Text),
    sa.Column("trace", sa.Text),
    sa.Column("invariants", sa.Text),
    sa.Column("tokens_in", sa.Integer, default=0),
    sa.Column("tokens_out", sa.Integer, default=0),
    sa.Column("llm_calls", sa.Integer, default=0),
    sa.Column("latency_ms", sa.Integer, default=0),
    sa.Column("created_at", sa.Float, nullable=False),
)

events = sa.Table(
    "events", metadata,
    sa.Column("seq", sa.Integer, primary_key=True, autoincrement=True),
    sa.Column("ticket_id", sa.String(40), index=True, nullable=False),
    sa.Column("ts", sa.Float, nullable=False),
    sa.Column("type", sa.String(48), nullable=False),
    sa.Column("payload", sa.Text),
)

commits = sa.Table(
    "commits", metadata,
    sa.Column("id", sa.String(40), primary_key=True),
    sa.Column("ticket_id", sa.String(40), unique=True, nullable=False),
    sa.Column("workspace", sa.String(64), index=True, nullable=False),
    sa.Column("fingerprint", sa.String(32)),
    sa.Column("diff", sa.Text),
    sa.Column("versions", sa.Text),
    sa.Column("actor", sa.String(128)),
    sa.Column("committed_at", sa.Float, nullable=False),
)

precedents = sa.Table(
    "precedents", metadata,
    sa.Column("id", sa.String(40), primary_key=True),
    sa.Column("workspace", sa.String(64), index=True, nullable=False),
    sa.Column("ticket_id", sa.String(40)),
    sa.Column("summary", sa.Text, nullable=False),
    sa.Column("decision", sa.String(32), nullable=False),
    sa.Column("note", sa.Text),
    sa.Column("plan", sa.Text),
    sa.Column("created_at", sa.Float, nullable=False),
)

# Sign-in accounts. A customer account is linked to the airline's customer record by email.
accounts = sa.Table(
    "accounts", metadata,
    sa.Column("id", sa.String(40), primary_key=True),
    sa.Column("email", sa.String(254), unique=True, nullable=False),
    sa.Column("name", sa.String(120), nullable=False),
    sa.Column("role", sa.String(16), nullable=False),  # customer | staff
    sa.Column("password_hash", sa.String(200), nullable=False),
    sa.Column("customer_id", sa.String(64), index=True),
    sa.Column("created_at", sa.Float, nullable=False),
)

# Which signed-in account submitted a ticket (customers may only see their own).
ticket_owners = sa.Table(
    "ticket_owners", metadata,
    sa.Column("ticket_id", sa.String(40), primary_key=True),
    sa.Column("account_id", sa.String(40), index=True, nullable=False),
)


def dumps(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"), default=str)


def loads(value: str | None) -> Any:
    return json.loads(value) if value else None


def index_columns(kind: str, doc: dict) -> dict:
    """Lookup columns used by deterministic authentication."""
    if kind != "user" or "email" not in doc:
        return {"email": None, "name_zip": None}
    name, zip_code = doc.get("name") or {}, (doc.get("address") or {}).get("zip", "")
    return {"email": doc["email"].lower(),
            "name_zip": f"{name.get('first_name', '').lower()}|{name.get('last_name', '').lower()}|{zip_code}"}


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


class StaleStateError(RuntimeError):
    """The committed state changed after the fork read it; the plan must be re-derived."""


def _normalize_url(url: str) -> str:
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://"):]
    if url.startswith("postgresql://"):
        url = "postgresql+asyncpg://" + url[len("postgresql://"):]
    # asyncpg does not understand libpq's sslmode/channel_binding query params.
    if url.startswith("postgresql+asyncpg://") and "?" in url:
        base, query = url.split("?", 1)
        kept = [p for p in query.split("&") if not p.startswith(("sslmode=", "channel_binding="))]
        url = base + ("?" + "&".join(kept) if kept else "")
    return url


class Database:
    def __init__(self, url: str):
        self.url = _normalize_url(url)
        kwargs: dict[str, Any] = {}
        if self.url.startswith("postgresql+asyncpg://"):
            kwargs["connect_args"] = {"ssl": "require"} if "localhost" not in self.url else {}
            kwargs["pool_pre_ping"] = True
        self.engine: AsyncEngine = create_async_engine(self.url, **kwargs)
        self.is_postgres = self.url.startswith("postgresql")

    async def create(self) -> None:
        async with self.engine.begin() as conn:
            await conn.run_sync(metadata.create_all)

    # ------------------------------------------------------------ seeding
    async def entity_count(self, workspace: str) -> int:
        async with self.engine.connect() as conn:
            return (await conn.execute(sa.select(sa.func.count()).select_from(entities)
                                       .where(entities.c.workspace == workspace))).scalar_one()

    async def seed(self, workspace: str, db_json: Path, kinds: dict[str, str], reset: bool = False) -> int:
        """Load a tau2-style db.json; ``kinds`` maps its top-level keys to entity kinds."""
        data = json.loads(db_json.read_text(encoding="utf-8"))
        rows = [{"workspace": workspace, "kind": kind, "id": eid, "doc": dumps(doc), "version": 1,
                 **index_columns(kind, doc)}
                for plural, kind in kinds.items() for eid, doc in data[plural].items()]
        async with self.engine.begin() as conn:
            if reset:
                ids = sa.select(tickets.c.id).where(tickets.c.workspace == workspace)
                await conn.execute(runs.delete().where(runs.c.ticket_id.in_(ids)))
                await conn.execute(events.delete().where(events.c.ticket_id.in_(ids)))
                for table in (entities, commits, precedents, tickets):
                    await conn.execute(table.delete().where(table.c.workspace == workspace))
            for i in range(0, len(rows), 500):
                await conn.execute(entities.insert(), rows[i:i + 500])
        return len(rows)

    # ------------------------------------------------------------ commit
    async def commit_write_set(self, workspace: str, ticket_id: str, touched: dict[Key, int],
                               write_set: dict[Key, dict], fingerprint: str, diff: list[dict],
                               actor: str) -> dict:
        """Atomically apply a fork's write set iff nothing it touched has changed."""
        async with self.engine.begin() as conn:
            existing = (await conn.execute(sa.select(commits).where(commits.c.ticket_id == ticket_id))).mappings().first()
            if existing:
                return {"commit_id": existing["id"], "idempotent_replay": True,
                        "versions": loads(existing["versions"])}
            new_versions = {}
            for (kind, eid), seen in sorted(touched.items()):
                q = sa.select(entities.c.version).where(entities.c.workspace == workspace,
                                                        entities.c.kind == kind, entities.c.id == eid)
                if self.is_postgres:
                    q = q.with_for_update()
                current = (await conn.execute(q)).scalar_one_or_none()
                if seen == 0 and current is None:
                    continue  # entity created by this fork and still absent: insert below
                if current != seen:
                    raise StaleStateError(f"{kind} {eid}: read at v{seen}, now v{current}")
            for (kind, eid), doc in sorted(write_set.items()):
                seen = touched[(kind, eid)]
                if seen == 0:
                    try:
                        async with conn.begin_nested():
                            await conn.execute(entities.insert().values(
                                workspace=workspace, kind=kind, id=eid, doc=dumps(doc), version=1,
                                **index_columns(kind, doc)))
                    except sa.exc.IntegrityError:
                        raise StaleStateError(f"{kind} {eid}: created concurrently")
                    new_versions[f"{kind}:{eid}"] = 1
                    continue
                res = await conn.execute(
                    entities.update()
                    .where(entities.c.workspace == workspace, entities.c.kind == kind,
                           entities.c.id == eid, entities.c.version == seen)
                    .values(doc=dumps(doc), version=seen + 1))
                if res.rowcount != 1:
                    raise StaleStateError(f"{kind} {eid}: concurrent update")
                new_versions[f"{kind}:{eid}"] = seen + 1
            commit_id = new_id("cmt")
            await conn.execute(commits.insert().values(
                id=commit_id, ticket_id=ticket_id, workspace=workspace, fingerprint=fingerprint,
                diff=dumps(diff), versions=dumps(new_versions), actor=actor, committed_at=time.time()))
            return {"commit_id": commit_id, "idempotent_replay": False, "versions": new_versions}


class SqlRepository:
    """Repository (read side) bound to one workspace."""

    def __init__(self, db: Database, workspace: str):
        self.db, self.workspace = db, workspace

    async def get(self, kind: str, entity_id: str) -> tuple[dict, int] | None:
        async with self.db.engine.connect() as conn:
            row = (await conn.execute(sa.select(entities.c.doc, entities.c.version).where(
                entities.c.workspace == self.workspace, entities.c.kind == kind,
                entities.c.id == entity_id))).first()
        return (json.loads(row.doc), row.version) if row else None

    async def find_user_by_email(self, email: str) -> list[str]:
        async with self.db.engine.connect() as conn:
            rows = (await conn.execute(sa.select(entities.c.id).where(
                entities.c.workspace == self.workspace, entities.c.kind == "user",
                entities.c.email == email.strip().lower()))).all()
        return [r.id for r in rows]

    async def find_user_by_name_zip(self, first: str, last: str, zip_code: str) -> list[str]:
        key = f"{first.strip().lower()}|{last.strip().lower()}|{zip_code.strip()}"
        async with self.db.engine.connect() as conn:
            rows = (await conn.execute(sa.select(entities.c.id).where(
                entities.c.workspace == self.workspace, entities.c.kind == "user",
                entities.c.name_zip == key))).all()
        return [r.id for r in rows]

    async def list_kind(self, kind: str) -> list[tuple[str, dict]]:
        async with self.db.engine.connect() as conn:
            rows = (await conn.execute(sa.select(entities.c.id, entities.c.doc).where(
                entities.c.workspace == self.workspace, entities.c.kind == kind))).all()
        return [(r.id, json.loads(r.doc)) for r in rows]


class MemoryRepository:
    """In-memory repository over a raw tau2-style db.json dict (evaluation and tests)."""

    def __init__(self, data: dict, kinds: dict[str, str]):
        self.docs: dict[Key, dict] = {}
        for plural, kind in kinds.items():
            for eid, doc in data[plural].items():
                self.docs[(kind, eid)] = doc
        self.versions: dict[Key, int] = {k: 1 for k in self.docs}

    async def get(self, kind: str, entity_id: str):
        key = (kind, entity_id)
        return (self.docs[key], self.versions[key]) if key in self.docs else None

    async def find_user_by_email(self, email: str) -> list[str]:
        e = email.strip().lower()
        return [eid for (k, eid), d in self.docs.items() if k == "user" and d["email"].lower() == e]

    async def find_user_by_name_zip(self, first: str, last: str, zip_code: str) -> list[str]:
        f, l, z = first.strip().lower(), last.strip().lower(), zip_code.strip()
        return [eid for (k, eid), d in self.docs.items() if k == "user"
                and d["name"]["first_name"].lower() == f and d["name"]["last_name"].lower() == l
                and d["address"]["zip"] == z]

    async def list_kind(self, kind: str) -> list[tuple[str, dict]]:
        return [(eid, d) for (k, eid), d in self.docs.items() if k == kind]


def database_from_env() -> Database:
    default = f"sqlite+aiosqlite:///{Path(__file__).resolve().parents[1] / 'quorum.sqlite3'}"
    return Database(os.environ.get("DATABASE_URL") or default)
