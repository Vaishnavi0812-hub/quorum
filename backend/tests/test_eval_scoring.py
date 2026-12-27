from eval.run_eval import classify, score
from quorum.store import EMPTY_FINGERPRINT


def rec(gt, fps, majority, unanimous, auth=True):
    return {"task_id": "x", "gt": gt, "auth": {"correct": auth}, "intake_tokens": 10, "latency_s": 1,
            "resolvers": [{"provider": p, "fingerprint": fp, "calls": 2, "tokens": 100} for p, fp in fps.items()],
            "quorum_majority": {"outcome": majority[0], "winner": majority[1]},
            "quorum_unanimous": {"outcome": unanimous[0], "winner": unanimous[1]}}


def test_classify():
    assert classify("A", "A") == "correct"
    assert classify("B", "A") == "harmful"
    assert classify(EMPTY_FINGERPRINT, "A") == "deferred"
    assert classify(None, "A") == "deferred"
    assert classify(EMPTY_FINGERPRINT, EMPTY_FINGERPRINT) == "correct"


def test_score():
    records = [
        rec("A", {"m": "A", "g": "A", "q": "B"}, ("commit", "A"), ("escalate", None)),
        rec("A", {"m": "B", "g": "B", "q": "A"}, ("commit", "B"), ("escalate", None)),
        rec("A", {"m": None, "g": "C", "q": "A"}, ("escalate", None), ("escalate", None)),
        rec(EMPTY_FINGERPRINT, {"m": EMPTY_FINGERPRINT, "g": EMPTY_FINGERPRINT, "q": EMPTY_FINGERPRINT},
            ("no_action", EMPTY_FINGERPRINT), ("no_action", EMPTY_FINGERPRINT)),
    ]
    s = score(records)
    assert s["single:m"] == {"correct": 0.5, "harmful": 0.25, "deferred": 0.25, "n": 4, "unavailable": 0.0}
    assert s["single:q"]["harmful"] == 0.25
    assert s["quorum:majority"]["correct"] == 0.5 and s["quorum:majority"]["harmful"] == 0.25
    assert s["quorum:majority"]["precision_when_autonomous"] == 2 / 3
    assert s["quorum:unanimous"]["harmful"] == 0 and s["quorum:unanimous"]["deferred"] == 0.75
    assert s["avg_llm_calls_per_ticket"] == 7


def test_unavailable_counts_infrastructure_failures_only():
    records = [rec("A", {"m": None, "g": None, "q": "A"}, ("escalate", None), ("escalate", None))]
    records[0]["resolvers"][0].update(status="failed", error="quota_exhausted: m: daily limit")
    records[0]["resolvers"][1].update(status="failed", error="bad_output: g: no JSON object")
    s = score(records)
    assert s["single:m"]["unavailable"] == 1.0  # quota: the model never decided
    assert s["single:g"]["unavailable"] == 0.0  # unreadable reply: the model's own failure
    assert s["single:m"]["deferred"] == 1.0
