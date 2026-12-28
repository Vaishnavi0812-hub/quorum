"""Accounts, sessions and the separation between the traveller and staff dashboards."""

import os
import time

import pytest

from quorum.accounts import (DEMO_CUSTOMER_PASSWORD, DEMO_STAFF_PASSWORD, hash_password, make_token, read_token,
                             staff_code_ok, verify_password)


def test_password_hashing_is_salted_and_verifiable():
    a, b = hash_password("Travel2026"), hash_password("Travel2026")
    assert a != b and "Travel2026" not in a
    assert verify_password("Travel2026", a) and not verify_password("travel2026", a)


def test_wrong_staff_code_is_rejected():
    assert not staff_code_ok("QA-0000-0000-0000")
    assert not staff_code_ok("")


def test_session_tokens_expire_and_cannot_be_forged():
    acc = {"id": "acc_1", "role": "customer", "name": "A", "email": "a@x.com", "customer_id": "u1"}
    tok, exp = make_token("s3cret", acc, remember=False)
    assert read_token("s3cret", tok).customer_id == "u1"
    assert exp - time.time() < 13 * 3600
    assert make_token("s3cret", acc, remember=True)[1] - time.time() > 29 * 24 * 3600
    assert read_token("other-secret", tok) is None
    body, sig = tok.rsplit(".", 1)
    forged = make_token("s3cret", {**acc, "role": "staff"}, False)[0].rsplit(".", 1)[0] + "." + sig
    assert read_token("s3cret", forged) is None


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{tmp_path_factory.mktemp('db') / 'a.sqlite3'}"
    os.environ["QUORUM_SECRET"] = "test-secret"
    os.environ["STAFF_SIGNUP_CODE"] = "TEST-CODE"
    from fastapi.testclient import TestClient
    import importlib
    import quorum.api as api
    importlib.reload(api)
    with TestClient(api.app) as c:
        yield c
    for k in ("STAFF_SIGNUP_CODE",):
        os.environ.pop(k, None)


def login(client, role, email, password, remember=False):
    return client.post("/api/auth/login", json={"role": role, "email": email, "password": password, "remember": remember})


def auth(tok):
    return {"authorization": f"Bearer {tok}"}


def test_demo_accounts_log_in_to_their_own_dashboard_only(client):
    r = login(client, "customer", "isabella.muller7926@example.com", DEMO_CUSTOMER_PASSWORD)
    assert r.status_code == 200
    tok = r.json()["token"]
    trips = client.get("/api/me/trips", headers=auth(tok)).json()
    assert trips["first_name"] == "Isabella" and trips["trips"]
    assert client.get("/api/tickets", headers=auth(tok)).status_code == 403          # staff queue
    assert client.get("/api/entities/user/mia_li_3668", headers=auth(tok)).status_code == 403
    assert login(client, "staff", "isabella.muller7926@example.com", DEMO_CUSTOMER_PASSWORD).status_code == 403

    s = login(client, "staff", "priya.nair@quorumair.com", DEMO_STAFF_PASSWORD)
    assert s.status_code == 200
    stok = s.json()["token"]
    assert client.get("/api/tickets", headers=auth(stok)).status_code == 200
    assert client.get("/api/me/trips", headers=auth(stok)).status_code == 403
    assert login(client, "customer", "priya.nair@quorumair.com", DEMO_STAFF_PASSWORD).status_code == 403


def test_wrong_password_and_no_session_are_refused(client):
    assert login(client, "customer", "isabella.muller7926@example.com", "nope12345").status_code == 401
    assert client.get("/api/me/trips").status_code == 401
    assert client.get("/api/me/trips", headers=auth("garbage.token")).status_code == 401


def test_staff_signup_needs_the_staff_code(client):
    body = {"role": "staff", "name": "New Agent", "email": "new.agent@quorumair.com", "password": "Welcome123"}
    assert client.post("/api/auth/signup", json={**body, "staff_code": "WRONG"}).status_code == 403
    r = client.post("/api/auth/signup", json={**body, "staff_code": "TEST-CODE"})
    assert r.status_code == 200 and r.json()["account"]["role"] == "staff"
    assert client.post("/api/auth/signup", json={**body, "staff_code": "TEST-CODE"}).status_code == 400  # duplicate


def test_customer_signup_links_to_bookings_by_email(client):
    bad = {"role": "customer", "email": "nobody@example.com", "password": "Welcome123"}
    assert client.post("/api/auth/signup", json=bad).status_code == 400
    weak = {"role": "customer", "email": "mia.li3818@example.com", "password": "short"}
    assert client.post("/api/auth/signup", json=weak).status_code == 400
    r = client.post("/api/auth/signup", json={**weak, "password": "Welcome123", "remember": True})
    assert r.status_code == 200
    trips = client.get("/api/me/trips", headers=auth(r.json()["token"])).json()
    assert trips["user_id"] == "mia_li_3668"
    again = client.post("/api/auth/signup", json={**weak, "password": "Welcome123"})
    assert again.status_code == 400


def test_customers_cannot_see_other_customers_requests(client):
    tok = login(client, "customer", "sophia.taylor4639@example.com", DEMO_CUSTOMER_PASSWORD).json()["token"]
    assert client.get("/api/tickets/tkt_doesnotexist", headers=auth(tok)).status_code == 404
    assert client.get("/api/me/requests", headers=auth(tok)).json() == []


def test_customer_sees_only_own_reservation(client):
    tok = client.post("/api/auth/login", json={"role": "customer", "email": "omar.davis7857@example.com",
                                              "password": "Travel2026"}).json()["token"]
    h = {"authorization": f"Bearer {tok}"}
    trips = client.get("/api/me/trips", headers=h).json()
    mine = trips["trips"][0]["reservation_id"]
    r = client.get(f"/api/entities/reservation/{mine}", headers=h)
    assert r.status_code == 200 and r.json()["commits"] == []
    assert client.get("/api/entities/reservation/3RK2T9", headers=h).status_code == 404
    assert client.get("/api/entities/user/omar_davis_3817", headers=h).status_code == 403
