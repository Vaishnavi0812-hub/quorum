"""HTTP API (FastAPI) and static frontend hosting."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import os
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from pathlib import Path

import sqlalchemy as sa
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

load_dotenv(Path(__file__).resolve().parents[1] / ".env")

from quorum.arbiter import QuorumPolicy  # noqa: E402
from quorum.benchmark import load_tasks  # noqa: E402
from quorum.db import commits, database_from_env, entities, events, loads, tickets  # noqa: E402
from quorum.domain import domains  # noqa: E402
from quorum.domain.airline.traveller import traveller_view  # noqa: E402
from quorum.store import EntityNotFound  # noqa: E402
from quorum.llm import LLMPool, providers_from_env  # noqa: E402
from quorum.orchestrator import Engine  # noqa: E402

# Each domain runs in its own workspace (its own data, tickets, commits and operator memory).
WORKSPACES = {"airline": os.environ.get("QUORUM_WORKSPACE", "airline")}
SECRET = os.environ.get("QUORUM_SECRET", "dev-secret-change-me")
ACCESS_CODE = os.environ.get("OPERATOR_ACCESS_CODE", "quorum-demo")
FRONTEND_DIR = Path(os.environ.get("QUORUM_FRONTEND_DIR", Path(__file__).resolve().parents[2] / "frontend" / "out"))
EVAL_DIR = Path(__file__).resolve().parents[1] / "eval" / "results"


class State:
    engines: dict[str, Engine]
    pool: LLMPool

    @property
    def engine(self) -> Engine:  # any engine: they share the database and the model pool
        return next(iter(self.engines.values()))


state = State()


def engine_for(domain: str) -> Engine:
    e = state.engines.get(domain)
    if e is None:
        raise HTTPException(404, f"unknown domain '{domain}'; available: {sorted(state.engines)}")
    return e


async def engine_of_ticket(tid: str) -> Engine:
    async with state.engine.db.engine.connect() as conn:
        ws = (await conn.execute(sa.select(tickets.c.workspace).where(tickets.c.id == tid))).scalar_one_or_none()
    e = next((e for e in state.engines.values() if e.workspace == ws), None)
    if e is None:
        raise HTTPException(404, "ticket not found")
    return e


@asynccontextmanager
async def lifespan(app: FastAPI):
    db = database_from_env()
    await db.create()
    state.pool = pool = LLMPool(providers_from_env())
    policy = QuorumPolicy(k=int(os.environ.get("QUORUM_K", 2)), mode=os.environ.get("QUORUM_MODE", "majority"),
                          auto_commit_limit=float(os.environ.get("QUORUM_AUTO_COMMIT_LIMIT", 1000)))
    slots = asyncio.Semaphore(int(os.environ.get("QUORUM_MAX_CONCURRENT_TICKETS", 2)))
    state.engines = {}
    for name, dom in domains().items():
        ws = WORKSPACES.get(name, name)
        if await db.entity_count(ws) == 0:
            await db.seed(ws, dom.data_dir / "db.json", dom.kinds)
        engine = Engine(db, pool, dom, ws, policy, n_resolvers=int(os.environ.get("QUORUM_N", 3)), slots=slots)
        await engine.start()
        state.engines[name] = engine
    yield
    for engine in state.engines.values():
        await engine.stop()
    await pool.aclose()


app = FastAPI(title="Quorum API", version="0.1.0", lifespan=lifespan)

# The deployed UI is same-origin; CORS only matters for `next dev` against a local API.
_cors = [o.strip() for o in os.environ.get("QUORUM_CORS_ORIGINS", "http://localhost:3000").split(",") if o.strip()]
if _cors:
    from fastapi.middleware.cors import CORSMiddleware
    app.add_middleware(CORSMiddleware, allow_origins=_cors, allow_methods=["*"],
                       allow_headers=["*"], allow_credentials=False)


# ---------------------------------------------------------------- guards

class RateLimiter:
    def __init__(self, limit: int, window_s: float):
        self.limit, self.window = limit, window_s
        self.hits: dict[str, deque] = defaultdict(deque)

    def check(self, key: str) -> None:
        now = time.time()
        q = self.hits[key]
        while q and now - q[0] > self.window:
            q.popleft()
        if len(q) >= self.limit:
            raise HTTPException(429, f"rate limit: {self.limit} tickets per {int(self.window / 60)} min per client; "
                                     "free model quotas are shared by everyone using the demo")
        q.append(now)


ticket_limiter = RateLimiter(int(os.environ.get("QUORUM_TICKETS_PER_WINDOW", 6)), 600)


def client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    return fwd.split(",")[0].strip() if fwd else (request.client.host if request.client else "unknown")


def sign(name: str) -> str:
    return hmac.new(SECRET.encode(), name.encode(), hashlib.sha256).hexdigest()[:32]


def operator(x_operator_token: str | None = Header(default=None)) -> str:
    if not x_operator_token or "." not in x_operator_token:
        raise HTTPException(401, "operator sign-in required")
    name, sig = x_operator_token.rsplit(".", 1)
    if not hmac.compare_digest(sig, sign(name)):
        raise HTTPException(401, "invalid operator token")
    return name


# ---------------------------------------------------------------- models

class TicketIn(BaseModel):
    text: str = Field(min_length=10, max_length=4000)
    domain: str = "airline"


class LoginIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    code: str


class DecisionIn(BaseModel):
    choice: str = Field(description="candidate fingerprint, or 'reject'")
    note: str = Field(default="", max_length=2000)
    override_invariants: bool = False


# ---------------------------------------------------------------- routes

@app.get("/api/health")
async def health():
    return {"ok": True, "providers": state.pool.configured, "domains": sorted(state.engines),
            "build": os.environ.get("RENDER_GIT_COMMIT", "local")[:7]}


@app.get("/api/domains")
async def list_domains():
    return [{"name": n, "title": e.domain.title, "kinds": list(e.domain.kinds.values()),
             "examples": e.domain.entity_examples,
             "invariants": [{"code": i.code, "title": i.title} for i in e.domain.invariants]}
            for n, e in state.engines.items()]


@app.get("/api/config")
async def config(domain: str = "airline"):
    e = engine_for(domain)
    return {"domain": domain, "workspace": e.workspace, "resolvers": e.n, "policy": e.policy.__dict__,
            "providers": e.pool.status(),
            "invariants": [{"code": i.code, "title": i.title} for i in e.domain.invariants],
            "concurrency": e.concurrency}


@app.post("/api/auth/login")
async def login(body: LoginIn):
    if not hmac.compare_digest(body.code, ACCESS_CODE):
        raise HTTPException(401, "wrong access code")
    name = "".join(ch for ch in body.name if ch.isalnum() or ch in "-_ ").strip() or "operator"
    return {"token": f"{name}.{sign(name)}", "name": name}


@app.post("/api/tickets", status_code=202)
async def create_ticket(body: TicketIn, request: Request, idempotency_key: str | None = Header(default=None)):
    engine = engine_for(body.domain)
    if not engine.pool.configured:
        raise HTTPException(503, "no model provider is configured on this deployment (set a free API key)")
    ticket_limiter.check(client_ip(request))
    tid, created = await engine.submit(body.text.strip(), idempotency_key)
    return {"id": tid, "created": created, "domain": body.domain}


@app.get("/api/tickets")
async def list_tickets(limit: int = 50, domain: str | None = None, user_id: str | None = None):
    names = [domain] if domain else list(state.engines)
    by_ws = {engine_for(n).workspace: n for n in names}
    async with state.engine.db.engine.connect() as conn:
        rows = (await conn.execute(sa.select(tickets.c.id, tickets.c.text, tickets.c.status, tickets.c.user_id,
                                             tickets.c.created_at, tickets.c.updated_at, tickets.c.decision,
                                             tickets.c.workspace)
                                   .where(tickets.c.workspace.in_(list(by_ws)))
                                   .where(tickets.c.user_id == user_id.strip().lower() if user_id else sa.true())
                                   .order_by(tickets.c.created_at.desc()).limit(min(limit, 200)))).mappings().all()
    out = []
    for r in rows:
        d = loads(r["decision"]) or {}
        out.append({**{k: r[k] for k in ("id", "text", "status", "user_id", "created_at", "updated_at")},
                    "domain": by_ws[r["workspace"]],
                    "outcome": d.get("outcome"), "votes": [c["votes"] for c in d.get("clusters", [])]})
    return out


@app.get("/api/tickets/{tid}")
async def get_ticket(tid: str):
    engine = await engine_of_ticket(tid)
    t = await engine.get_ticket(tid)
    if not t:
        raise HTTPException(404, "ticket not found")
    return {**t, "domain": engine.domain.name}


@app.get("/api/tickets/{tid}/events")
async def ticket_events(tid: str, request: Request):
    """Server-sent events: full history first, then live updates."""
    engine = await engine_of_ticket(tid)
    q = engine.bus.subscribe(tid)

    async def stream():
        try:
            async with engine.db.engine.connect() as conn:
                past = (await conn.execute(sa.select(events).where(events.c.ticket_id == tid)
                                           .order_by(events.c.seq))).mappings().all()
            last = 0
            for e in past:
                last = e["seq"]
                yield f"data: {json.dumps({**dict(e), 'payload': loads(e['payload'])}, default=str)}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=15)
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
                    continue
                if msg["seq"] > last:
                    yield f"data: {json.dumps(msg, default=str)}\n\n"
        finally:
            engine.bus.unsubscribe(tid, q)

    return StreamingResponse(stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.post("/api/tickets/{tid}/decision")
async def decide_ticket(tid: str, body: DecisionIn, who: str = Depends(operator)):
    try:
        engine = await engine_of_ticket(tid)
        return await engine.operator_decide(tid, body.choice, body.note, who, body.override_invariants)
    except LookupError as exc:
        raise HTTPException(404, str(exc))
    except ValueError as exc:
        raise HTTPException(409, str(exc))


@app.post("/api/tickets/{tid}/rerun")
async def rerun_ticket(tid: str, who: str = Depends(operator)):
    engine = await engine_of_ticket(tid)
    t = await engine.get_ticket(tid)
    if not t:
        raise HTTPException(404, "ticket not found")
    if t["status"] in ("committed", "running", "queued"):
        raise HTTPException(409, f"ticket is {t['status']}")
    await engine.rerun(tid)
    return {"status": "queued"}


@app.get("/api/entities/{kind}/{eid:path}")
async def get_entity(kind: str, eid: str, domain: str = "airline"):
    engine = engine_for(domain)
    kinds = list(engine.domain.kinds.values())
    if kind not in kinds:
        raise HTTPException(400, f"kind must be one of {kinds}")
    ws = engine.workspace
    async with engine.db.engine.connect() as conn:
        row = (await conn.execute(sa.select(entities.c.doc, entities.c.version).where(
            entities.c.workspace == ws, entities.c.kind == kind, entities.c.id == eid))).first()
        history = (await conn.execute(sa.select(commits).where(commits.c.workspace == ws)
                                      .order_by(commits.c.committed_at.desc()).limit(300))).mappings().all()
    if not row:
        raise HTTPException(404, "not found")
    key = f"{kind}:{eid}"
    return {"kind": kind, "id": eid, "version": row.version, "doc": json.loads(row.doc),
            "commits": [{"id": c["id"], "ticket_id": c["ticket_id"], "actor": c["actor"],
                         "committed_at": c["committed_at"], "version": loads(c["versions"]).get(key),
                         "diff": [d for d in (loads(c["diff"]) or []) if d["kind"] == kind and d["id"] == eid]}
                        for c in history if key in (loads(c["versions"]) or {})]}


@app.get("/api/stats")
async def stats(domain: str = "airline"):
    engine = engine_for(domain)
    async with engine.db.engine.connect() as conn:
        rows = (await conn.execute(sa.select(tickets.c.status, sa.func.count()).where(
            tickets.c.workspace == engine.workspace).group_by(tickets.c.status))).all()
    return {"by_status": {s: n for s, n in rows}, "providers": state.pool.status()}


_samples: dict[str, list] = {}


_demo_travellers: list[dict] = []


@app.get("/api/travellers/demo")
async def demo_travellers():
    """Real customers from the airline dataset, for trying the traveller app without an account."""
    if not _demo_travellers:
        engine = engine_for("airline")
        seen = []
        for t in sorted(await load_tasks(domain="airline"), key=lambda t: t.split != "test"):
            if t.user_id and t.user_id not in seen:
                seen.append(t.user_id)
        for uid in seen:
            try:
                v = await traveller_view(engine.repo, uid)
            except EntityNotFound:
                continue
            upcoming = [t for t in v["trips"] if t["status"] == "upcoming"]
            if upcoming:
                _demo_travellers.append({"user_id": uid, "name": f"{v['first_name']} {v['last_name']}",
                                         "membership": v["membership"], "upcoming": len(upcoming),
                                         "next": f"{upcoming[0]['origin']} → {upcoming[0]['destination']}"})
    return _demo_travellers


@app.get("/api/travellers/{user_id}")
async def get_traveller(user_id: str):
    try:
        return await traveller_view(engine_for("airline").repo, user_id.strip().lower())
    except EntityNotFound:
        raise HTTPException(404, "We could not find that customer ID.")


@app.get("/api/samples")
async def samples(domain: str = "airline"):
    """Real benchmark tickets (tau2-bench, test split first) to try in the demo."""
    engine_for(domain)
    if domain not in _samples:
        tasks = sorted(await load_tasks(domain=domain), key=lambda t: t.split != "test")
        _samples[domain] = [{"task_id": t.task_id, "text": t.ticket, "expects_change": bool(t.gt_diff)}
                            for t in tasks][:12]
    return _samples[domain]


@app.get("/api/precedents")
async def list_precedents(domain: str = "airline"):
    rows = await engine_for(domain).memory.all()
    return [{k: r[k] for k in ("id", "ticket_id", "summary", "decision", "note", "created_at")} for r in rows]


@app.get("/api/eval")
async def eval_results():
    files = sorted(EVAL_DIR.glob("*.summary.json")) if EVAL_DIR.exists() else []
    if not files:
        raise HTTPException(404, "no evaluation has been run on this deployment yet")
    return [json.loads(f.read_text(encoding="utf-8")) for f in files]


@app.post("/api/admin/reset")
async def reset(domain: str = "airline", who: str = Depends(operator)):
    engine = engine_for(domain)
    if any(t["status"] in ("running", "queued") for t in await list_tickets(200, domain)):
        raise HTTPException(409, "tickets are in flight")
    await engine.db.seed(engine.workspace, engine.domain.data_dir / "db.json", engine.domain.kinds, reset=True)
    engine.index = await engine.domain.build_index(engine.repo)
    return {"status": "reset", "domain": domain, "by": who}


@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception):
    return JSONResponse({"detail": "internal error"}, status_code=500)


# ---------------------------------------------------------------- frontend
if FRONTEND_DIR.exists():
    app.mount("/_next", StaticFiles(directory=FRONTEND_DIR / "_next"), name="next-assets")

    @app.api_route("/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def spa(path: str):
        if path == "api" or path.startswith("api/"):
            return JSONResponse({"detail": "not found"}, status_code=404)
        candidates = [FRONTEND_DIR / path, FRONTEND_DIR / f"{path}.html", FRONTEND_DIR / path / "index.html"]
        head, _, name = path.rpartition("/")
        if name.startswith("__next.") and name.endswith(".txt"):
            # Client navigation asks for "__next.seg.__PAGE__.txt"; the export writes "__next.seg/__PAGE__.txt".
            parts = name[:-4].split(".")
            for k in range(2, len(parts)):
                rel = ".".join(parts[:k]) + "/" + "/".join(parts[k:]) + ".txt"
                candidates.append(FRONTEND_DIR / head / rel if head else FRONTEND_DIR / rel)
        for candidate in candidates:
            if candidate.is_file() and FRONTEND_DIR in candidate.resolve().parents:
                return FileResponse(candidate)
        not_found = FRONTEND_DIR / "404.html"
        if not_found.is_file():
            return FileResponse(not_found, status_code=404)
        return FileResponse(FRONTEND_DIR / "index.html")
