"""Sign-in for the two dashboards: travellers and airline staff.

- Travellers sign in with the email on their bookings. No password.
- Airline staff share one password, set as STAFF_PASSWORD in the environment (backend/.env locally,
  the host's environment variables in production). It never appears in the source.
- Sessions are HMAC-signed tokens carrying the role, name and expiry ("remember me" lasts 30 days,
  otherwise 12 hours).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time
from dataclasses import dataclass

SHORT_SESSION, LONG_SESSION = 12 * 3600, 30 * 24 * 3600


def staff_password() -> str | None:
    # OPERATOR_ACCESS_CODE is the older name for the same setting.
    return (os.environ.get("STAFF_PASSWORD") or os.environ.get("OPERATOR_ACCESS_CODE") or "").strip() or None


def staff_password_ok(given: str) -> bool:
    expected = staff_password()
    if not expected or not given:
        return False
    return hmac.compare_digest(given.strip().encode(), expected.encode())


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


# Ten travellers from the demo airline, shown on the sign-in page for quick access.
DEMO_CUSTOMERS = ["isabella_muller_2311", "sophia_taylor_9065", "aarav_garcia_1177", "omar_davis_3817",
                  "amelia_sanchez_4739", "aarav_ahmed_6699", "anya_garcia_5901", "sophia_silva_7557",
                  "omar_rossi_1241", "ethan_martin_2396"]
