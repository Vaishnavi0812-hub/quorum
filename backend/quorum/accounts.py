"""Accounts for the two dashboards: travellers and airline staff.

- Passwords are stored as salted PBKDF2-SHA256 hashes, never in plain text.
- A traveller account is linked to the airline's customer record by the email used for bookings.
- A staff account can only be created with the shared staff code. Only a salted hash of the code
  is in the source; set STAFF_SIGNUP_CODE to replace it on a deployment.
- Sessions are HMAC-signed tokens carrying the account, role and expiry ("remember me" lasts 30 days,
  otherwise 12 hours).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time
from dataclasses import dataclass

import sqlalchemy as sa

from quorum.db import Database, accounts, new_id

ITERATIONS = 300_000
# Salted hash of the shared staff code (the code itself is given to the airline, not stored here).
STAFF_CODE_HASH = ("pbkdf2_sha256$300000$9cb4624ae6af5f365170a33a66afbd75$"
                   "396e9c432b2102504dc9a5a5fdd7c4697b60387589b7832054b24195d9dd38d0")
SHORT_SESSION, LONG_SESSION = 12 * 3600, 30 * 24 * 3600
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def hash_password(password: str, salt: str | None = None, iterations: int = ITERATIONS) -> str:
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), iterations).hex()
    return f"pbkdf2_sha256${iterations}${salt}${digest}"


def verify_password(password: str, stored: str) -> bool:
    try:
        _, iterations, salt, _ = stored.split("$")
        return hmac.compare_digest(hash_password(password, salt, int(iterations)), stored)
    except ValueError:
        return False


def staff_code_ok(code: str) -> bool:
    override = os.environ.get("STAFF_SIGNUP_CODE")
    if override:
        return hmac.compare_digest(code.strip(), override)
    return verify_password(code.strip().upper(), STAFF_CODE_HASH)


def check_password_strength(password: str) -> None:
    if len(password) < 8 or not re.search(r"[A-Za-z]", password) or not re.search(r"\d", password):
        raise AccountError("Use at least 8 characters, with letters and at least one number.")


class AccountError(ValueError):
    pass


@dataclass
class Session:
    account_id: str
    role: str
    name: str
    email: str
    customer_id: str | None
    expires: float


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def make_token(secret: str, acc: dict, remember: bool) -> tuple[str, float]:
    exp = time.time() + (LONG_SESSION if remember else SHORT_SESSION)
    body = _b64(json.dumps({"a": acc["id"], "r": acc["role"], "n": acc["name"], "e": acc["email"],
                            "c": acc.get("customer_id"), "x": exp}, separators=(",", ":")).encode())
    sig = _b64(hmac.new(secret.encode(), body.encode(), hashlib.sha256).digest())
    return f"{body}.{sig}", exp


def read_token(secret: str, token: str | None) -> Session | None:
    if not token or "." not in token:
        return None
    body, sig = token.rsplit(".", 1)
    expected = _b64(hmac.new(secret.encode(), body.encode(), hashlib.sha256).digest())
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        d = json.loads(_unb64(body))
    except ValueError:
        return None
    if d.get("x", 0) < time.time():
        return None
    return Session(d["a"], d["r"], d["n"], d["e"], d.get("c"), d["x"])


class AccountStore:
    def __init__(self, db: Database):
        self.db = db

    async def by_email(self, email: str) -> dict | None:
        async with self.db.engine.connect() as conn:
            row = (await conn.execute(sa.select(accounts).where(accounts.c.email == email.strip().lower()))).mappings().first()
        return dict(row) if row else None

    async def by_customer(self, customer_id: str) -> dict | None:
        async with self.db.engine.connect() as conn:
            row = (await conn.execute(sa.select(accounts).where(accounts.c.customer_id == customer_id))).mappings().first()
        return dict(row) if row else None

    async def create(self, *, email: str, name: str, password: str, role: str, customer_id: str | None = None,
                     check_strength: bool = True) -> dict:
        email = email.strip().lower()
        if not EMAIL.match(email):
            raise AccountError("Enter a valid email address.")
        if not name.strip():
            raise AccountError("Enter your name.")
        if check_strength:
            check_password_strength(password)
        if await self.by_email(email):
            raise AccountError("An account with this email already exists. Log in instead.")
        row = {"id": new_id("acc"), "email": email, "name": name.strip()[:120], "role": role,
               "password_hash": hash_password(password), "customer_id": customer_id, "created_at": time.time()}
        try:
            async with self.db.engine.begin() as conn:
                await conn.execute(accounts.insert().values(**row))
        except sa.exc.IntegrityError:
            raise AccountError("An account with this email already exists. Log in instead.")
        return row

    async def authenticate(self, email: str, password: str) -> dict | None:
        acc = await self.by_email(email)
        if acc and verify_password(password, acc["password_hash"]):
            return acc
        if not acc:
            hash_password(password)  # same work whether or not the email exists
        return None


# Demo accounts, created on start-up if missing. Travellers are real customers of the demo airline.
DEMO_CUSTOMER_PASSWORD = "Travel2026"
DEMO_STAFF_PASSWORD = "Staff2026"
DEMO_CUSTOMERS = ["isabella_muller_2311", "sophia_taylor_9065", "aarav_garcia_1177", "omar_davis_3817",
                  "amelia_sanchez_4739", "aarav_ahmed_6699", "anya_garcia_5901", "sophia_silva_7557",
                  "omar_rossi_1241", "ethan_martin_2396"]
DEMO_STAFF = [("Priya Nair", "priya.nair@quorumair.com"), ("Daniel Okafor", "daniel.okafor@quorumair.com"),
              ("Lena Fischer", "lena.fischer@quorumair.com")]


async def seed_demo_accounts(store: AccountStore, repo) -> int:
    made = 0
    for uid in DEMO_CUSTOMERS:
        try:
            user, _ = await repo.get("user", uid)
        except LookupError:
            continue
        if await store.by_email(user["email"]) or await store.by_customer(uid):
            continue
        await store.create(email=user["email"], name=f"{user['name']['first_name']} {user['name']['last_name']}",
                           password=DEMO_CUSTOMER_PASSWORD, role="customer", customer_id=uid)
        made += 1
    for name, email in DEMO_STAFF:
        if not await store.by_email(email):
            await store.create(email=email, name=name, password=DEMO_STAFF_PASSWORD, role="staff")
            made += 1
    return made
