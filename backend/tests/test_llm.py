"""Provider error classification: a per-minute limit must not park a provider for an hour."""
from quorum.llm import _structured_retry

_BODY = ('[{"error":{"code":429,"message":"You exceeded your current quota, please check your plan",'
         '"details":[{"@type":"type.googleapis.com/google.rpc.QuotaFailure","violations":'
         '[{"quotaId":"GenerateRequestsPer%sPerProjectPerModel-FreeTier"}]},'
         '{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"37s"}]}}]')


def test_per_minute_quota_is_a_short_wait():
    assert _structured_retry(_BODY % "Minute") == (37.0, False)


def test_per_day_quota_parks_the_provider():
    assert _structured_retry(_BODY % "Day") == (37.0, True)


def test_unstructured_body_falls_back_to_wording():
    assert _structured_retry("Too many requests") == (0.0, None)
