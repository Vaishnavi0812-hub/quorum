"""Sign-in: travellers by booking email, airline staff by one shared password, each locked to their own dashboard."""

import os
import time

import pytest

from quorum.accounts import make_token, read_token, staff_password_ok


def test_staff_password_comes_from_the_environment(monkeypatch):
    monkeypatch.delenv("OPERATOR_ACCESS_CODE", raising=False)
    monkeypatch.delenv("STAFF_PASSWORD", raising=False)
    assert not staff_password_ok("anything")            # not configured: nobody gets in
    monkeypatch.setenv("STAFF_PASSWORD", "Gate-42")
    assert staff_password_ok("Gate-42")
    assert not staff_password_ok("gate-42")
    assert not staff_password_ok("")


def test_session_tokens_expire_and_cannot_be_forged():
    acc = {"id": "staff", "role": "staff", "name": "Airline staff", "email": ""}
    tok, _ = make_token("secret", acc, remember=False)
    s = read_token("secret", tok)
    assert s and s.role == "staff"
    assert read_token("other-secret", tok) is None
    body, sig = tok.rsplit(".", 1)
    assert read_token("secret", body[:-2] + "xx." + sig) is None
    long_tok, exp = make_token("secret", acc, remember=True)
    assert exp > time.time() + 29 * 24 * 3600 and read_token("secret", long_tok)


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{tmp_path_factory.mktemp('db') / 'a.sqlite3'}"
    os.environ["QUORUM_SECRET"] = "test-secret"
    os.environ["STAFF_PASSWORD"] = "TEST-PASS"
    from fastapi.testclient import TestClient
    import importlib
    import quorum.api as api
    importlib.reload(api)
    with TestClient(api.app) as c:
        yield c
    os.environ.pop("STAFF_PASSWORD", None)


def customer(client, email, remember=False):
    return client.post("/api/auth/login", json={"role": "customer", "email": email, "remember": remember})


def staff(client, password):
    return client.post("/api/auth/login", json={"role": "staff", "password": password})


def auth(tok):
    return {"authorization": f"Bearer {tok}"}


def test_traveller_signs_in_with_booking_email_only(client):
    r = customer(client, "  Isabella.Muller7926@example.com ", remember=True)
    assert r.status_code == 200 and r.json()["account"]["role"] == "customer"
    tok = r.json()["token"]
    trips = client.get("/api/me/trips", headers=auth(tok)).json()
    assert trips["user_id"] == "isabella_muller_2311" and trips["trips"]
    assert customer(client, "nobody@example.com").status_code == 401
    assert len(client.get("/api/auth/demo").json()) == 10


def test_staff_need_the_shared_password(client):
    assert staff(client, "wrong").status_code == 401
    assert staff(client, "").status_code == 401
    r = staff(client, "TEST-PASS")
    assert r.status_code == 200 and r.json()["account"]["role"] == "staff"


def test_each_role_only_reaches_its_own_dashboard(client):
    ctok = customer(client, "isabella.muller7926@example.com").json()["token"]
    assert client.get("/api/tickets", headers=auth(ctok)).status_code == 403        # staff queue
    assert client.get("/api/entities/user/mia_li_3668", headers=auth(ctok)).status_code == 403
    stok = staff(client, "TEST-PASS").json()["token"]
    assert client.get("/api/tickets", headers=auth(stok)).status_code == 200
    assert client.get("/api/me/trips", headers=auth(stok)).status_code == 403
    assert client.get("/api/me/trips").status_code == 401
    assert client.get("/api/me/trips", headers=auth("garbage.token")).status_code == 401


def test_customers_cannot_see_other_customers_requests(client):
    tok = customer(client, "sophia.taylor4639@example.com").json()["token"]
    assert client.get("/api/tickets/tkt_doesnotexist", headers=auth(tok)).status_code == 404
    assert client.get("/api/me/requests", headers=auth(tok)).json() == []


def test_customer_sees_only_own_reservation(client):
    h = auth(customer(client, "omar.davis7857@example.com").json()["token"])
    mine = client.get("/api/me/trips", headers=h).json()["trips"][0]["reservation_id"]
    r = client.get(f"/api/entities/reservation/{mine}", headers=h)
    assert r.status_code == 200 and r.json()["commits"] == []
    assert client.get("/api/entities/reservation/3RK2T9", headers=h).status_code == 404
    assert client.get("/api/entities/user/omar_davis_3817", headers=h).status_code == 403
