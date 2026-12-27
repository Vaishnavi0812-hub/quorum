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


async def test_json_mode_failure_falls_back_to_prompt_only_json():
    import json
    import httpx
    from pydantic import BaseModel
    from quorum.llm import LLMPool, ProviderConfig

    class Out(BaseModel):
        ok: bool

    bodies = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        bodies.append(body)
        if "response_format" in body:  # Groq's constrained decoder giving up on this output
            return httpx.Response(400, json={"error": {"message": "Failed to generate JSON. Please adjust your prompt.",
                                                       "code": "json_validate_failed"}})
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"ok": true}'}}],
                                         "usage": {"prompt_tokens": 5, "completion_tokens": 3}})

    pool = LLMPool([ProviderConfig("p", "https://example.test/v1", "m", "k", rpm=6000)])
    pool.client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    result, _, _ = await pool.call_json("p", [{"role": "user", "content": "x"}], Out)
    assert result.ok is True
    assert "response_format" in bodies[0] and "response_format" not in bodies[-1]
    await pool.aclose()
