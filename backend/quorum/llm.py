"""Model access layer for free-tier, OpenAI-compatible providers.

Quorum deliberately runs its resolvers on *different* model providers.
Agreement between agents only means something if their errors are not
correlated, and models from different vendors make different mistakes more
often than one model sampled several times. Spreading calls across providers
also spreads the free-tier rate limits.

Reliability features:
* per-provider request pacing (requests-per-minute budget);
* error classification: rate limit, daily quota exhausted, transient,
  bad request, bad output;
* exponential backoff with jitter for transient errors and short rate limits;
* daily-quota detection: the provider is parked until its reset time and the
  router fails over to another provider (visible in the trace);
* JSON outputs validated with pydantic and repaired once on failure.
"""

from __future__ import annotations

import asyncio
import json
import os
import random
import re
import time
from dataclasses import dataclass, field
from typing import Any, TypeVar

import httpx
from pydantic import BaseModel, ValidationError

T = TypeVar("T", bound=BaseModel)


class LLMError(RuntimeError):
    kind = "error"


class RateLimited(LLMError):
    kind = "rate_limited"


class QuotaExhausted(LLMError):
    kind = "quota_exhausted"


class TransientError(LLMError):
    kind = "transient"


class BadRequest(LLMError):
    kind = "bad_request"


class BadOutput(LLMError):
    kind = "bad_output"


class NoProviderAvailable(LLMError):
    kind = "no_provider"


@dataclass
class ProviderConfig:
    name: str
    base_url: str
    model: str
    api_key: str
    rpm: int
    json_mode: bool = True
    extra_headers: dict[str, str] = field(default_factory=dict)
    # Output budget. Reasoning models spend hidden "thinking" tokens from it, so providers without a
    # per-minute token cap get a large one; Groq's free tier counts max_tokens against 8k tokens/minute.
    min_output_tokens: int = 0


# Free tiers with no card required (verify the current limits in each console).
PROVIDER_DEFAULTS = {
    "mistral": ("https://api.mistral.ai/v1", "mistral-medium-latest", 50),
    "gemini": ("https://generativelanguage.googleapis.com/v1beta/openai", "gemini-3.5-flash", 5),
    "groq": ("https://api.groq.com/openai/v1", "openai/gpt-oss-120b", 6),
    "openrouter": ("https://openrouter.ai/api/v1", "nvidia/nemotron-3.5-super-vl:free", 15),
    # A second vendor's model on Groq's free tier (separate per-model limits), using the Groq key.
    "qwen": ("https://api.groq.com/openai/v1", "qwen/qwen3.8-27b", 4),
}
KEY_FALLBACK = {"qwen": "GROQ_API_KEY"}


OUTPUT_BUDGET = {"gemini": 8192, "openrouter": 8192, "mistral": 4096}


def providers_from_env() -> list[ProviderConfig]:
    out = []
    order = os.environ.get("QUORUM_PROVIDER_ORDER", "groq,openrouter,qwen,gemini,mistral").split(",")
    for name in [n.strip() for n in order if n.strip()]:
        if name not in PROVIDER_DEFAULTS:
            continue
        key = (os.environ.get(f"{name.upper()}_API_KEY", "").strip()
               or os.environ.get(KEY_FALLBACK.get(name, ""), "").strip())
        if not key:
            continue
        base, model, rpm = PROVIDER_DEFAULTS[name]
        out.append(ProviderConfig(
            name=name, base_url=os.environ.get(f"{name.upper()}_BASE_URL", base),
            model=os.environ.get(f"{name.upper()}_MODEL", model), api_key=key,
            rpm=int(os.environ.get(f"{name.upper()}_RPM", rpm)),
            extra_headers={"HTTP-Referer": "https://github.com/quorum", "X-Title": "Quorum"} if name == "openrouter" else {},
            min_output_tokens=int(os.environ.get(f"{name.upper()}_MIN_OUTPUT_TOKENS", OUTPUT_BUDGET.get(name, 0))),
        ))
    return out


@dataclass
class Usage:
    tokens_in: int = 0
    tokens_out: int = 0
    calls: int = 0
    latency_ms: int = 0

    def add(self, other: "Usage") -> None:
        self.tokens_in += other.tokens_in
        self.tokens_out += other.tokens_out
        self.calls += other.calls
        self.latency_ms += other.latency_ms


@dataclass
class ProviderState:
    config: ProviderConfig
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    next_slot: float = 0.0
    parked_until: float = 0.0
    last_error: str | None = None
    calls_today: int = 0
    failures: int = 0

    @property
    def available(self) -> bool:
        return time.time() >= self.parked_until

    def public(self) -> dict:
        return {"name": self.config.name, "model": self.config.model, "rpm": self.config.rpm,
                "available": self.available,
                "parked_for_s": max(0, int(self.parked_until - time.time())),
                "calls": self.calls_today, "failures": self.failures, "last_error": self.last_error}


_QUOTA_HINTS = re.compile(r"per day|daily|quota|RPD|requests per day|exceeded your current", re.I)
_JSON_MODE_FAILURE = re.compile(r"response_format|Failed to generate JSON|json_validate_failed", re.I)
_RETRY_DELAY = re.compile(r'"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"')
_QUOTA_ID = re.compile(r'"quotaId"\s*:\s*"([^"]+)"')


def _structured_retry(text: str) -> tuple[float, bool | None]:
    """Google-style 429 bodies name the exhausted quota and a retry delay.

    The same "exceeded your current quota" message is used for per-minute and per-day limits,
    so the quota id decides: only a per-day quota parks the provider.
    """
    delay = _RETRY_DELAY.search(text)
    ids = _QUOTA_ID.findall(text)
    per_day = any("PerDay" in q for q in ids) if ids else None
    return (float(delay.group(1)) if delay else 0.0), per_day


def extract_json(text: str) -> Any:
    text = (text or "").strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text)
    start = text.find("{")
    if start < 0:
        raise BadOutput("no JSON object in model output")
    obj, _ = json.JSONDecoder().raw_decode(text[start:])
    return obj


class LLMPool:
    """All configured providers, with pacing, retries and failover."""

    def __init__(self, configs: list[ProviderConfig], timeout_s: float = 120.0, max_retries: int = 3):
        self.states = {c.name: ProviderState(c) for c in configs}
        self.client = httpx.AsyncClient(timeout=httpx.Timeout(timeout_s, connect=10.0))
        self.max_retries = max_retries

    @property
    def configured(self) -> list[str]:
        return list(self.states)

    def available(self) -> list[str]:
        return [n for n, s in self.states.items() if s.available]

    def status(self) -> list[dict]:
        return [s.public() for s in self.states.values()]

    def assign(self, n: int, prefer: list[str] | None = None) -> list[str]:
        """Pick n providers, distinct where possible (diversity first)."""
        avail = self.available()
        if not avail:
            raise NoProviderAvailable("every configured model provider is rate-limited or out of daily quota")
        if prefer:
            avail = sorted(avail, key=lambda p: (p not in prefer, prefer.index(p) if p in prefer else 0))
        return [avail[i % len(avail)] for i in range(n)]

    async def _pace(self, st: ProviderState) -> None:
        async with st.lock:
            now = time.time()
            wait = st.next_slot - now
            st.next_slot = max(now, st.next_slot) + 60.0 / max(st.config.rpm, 1)
        if wait > 0:
            await asyncio.sleep(wait)

    async def _post(self, st: ProviderState, messages: list[dict], max_tokens: int, temperature: float) -> tuple[str, Usage]:
        cfg = st.config
        body: dict[str, Any] = {"model": cfg.model, "messages": messages,
                                "max_tokens": max(max_tokens, cfg.min_output_tokens),
                                "temperature": temperature}
        if cfg.json_mode:
            body["response_format"] = {"type": "json_object"}
        headers = {"Authorization": f"Bearer {cfg.api_key}", **cfg.extra_headers}
        await self._pace(st)
        t0 = time.time()
        try:
            resp = await self.client.post(f"{cfg.base_url}/chat/completions", json=body, headers=headers)
        except (httpx.TimeoutException, httpx.NetworkError) as exc:
            raise TransientError(f"{cfg.name}: {type(exc).__name__}")
        latency = int((time.time() - t0) * 1000)
        st.calls_today += 1
        if resp.status_code == 429:
            text = resp.text
            retry_after = float(resp.headers.get("retry-after", "0") or 0)
            hinted, per_day = _structured_retry(text)
            retry_after = retry_after or hinted
            if per_day is None:  # no structured detail: fall back to wording
                per_day = bool(_QUOTA_HINTS.search(text[:500])) and retry_after == 0
            if per_day or retry_after > 120:
                raise QuotaExhausted(f"{cfg.name}: {text[:200]}")
            err = RateLimited(f"{cfg.name}: rate limited")
            err.retry_after = retry_after or 5.0  # type: ignore[attr-defined]
            raise err
        if resp.status_code in (401, 403):
            raise QuotaExhausted(f"{cfg.name}: authentication failed ({resp.status_code}); check the API key")
        if resp.status_code == 402:
            raise QuotaExhausted(f"{cfg.name}: plan or billing not active (402): {resp.text[:200]}")
        if resp.status_code == 400 and cfg.json_mode and _JSON_MODE_FAILURE.search(resp.text):
            # The provider rejects JSON mode, or its constrained decoder failed on this output (Groq:
            # "Failed to generate JSON"). Retry with prompt-only JSON; our own parser and repair round
            # still validate the result.
            cfg.json_mode = False
            raise TransientError(f"{cfg.name}: JSON mode failed, retrying without it")
        if resp.status_code >= 500:
            raise TransientError(f"{cfg.name}: HTTP {resp.status_code}")
        if resp.status_code >= 400:
            raise BadRequest(f"{cfg.name}: HTTP {resp.status_code}: {resp.text[:300]}")
        data = resp.json()
        try:
            content = data["choices"][0]["message"].get("content") or ""
        except (KeyError, IndexError, TypeError):
            raise TransientError(f"{cfg.name}: malformed response envelope")
        u = data.get("usage") or {}
        return content, Usage(int(u.get("prompt_tokens") or 0), int(u.get("completion_tokens") or 0), 1, latency)

    async def call(self, provider: str, messages: list[dict], *, max_tokens: int = 1800,
                   temperature: float = 0.3) -> tuple[str, Usage]:
        st = self.states[provider]
        if not st.available:
            raise QuotaExhausted(f"{provider} is parked for {int(st.parked_until - time.time())}s")
        delay = 1.0
        for attempt in range(self.max_retries + 1):
            try:
                text, usage = await self._post(st, messages, max_tokens, temperature)
                st.last_error = None
                return text, usage
            except QuotaExhausted as exc:
                st.failures += 1
                st.last_error = str(exc)
                st.parked_until = time.time() + float(os.environ.get("QUORUM_PARK_SECONDS", 3600))
                raise
            except RateLimited as exc:
                st.failures += 1
                st.last_error = str(exc)
                wait = getattr(exc, "retry_after", 5.0)
                if attempt == self.max_retries or wait > 90:
                    raise
                await asyncio.sleep(wait + random.random())
            except TransientError as exc:
                st.failures += 1
                st.last_error = str(exc)
                if attempt == self.max_retries:
                    raise
                await asyncio.sleep(delay + random.random() * delay)
                delay *= 2
        raise TransientError(f"{provider}: retries exhausted")

    async def call_json(self, provider: str, messages: list[dict], model: type[T], **kw) -> tuple[T, str, Usage]:
        """Call, parse JSON, validate. One repair round on invalid output."""
        total = Usage()
        text, usage = await self.call(provider, messages, **kw)
        total.add(usage)
        try:
            return model.model_validate(extract_json(text)), text, total
        except (BadOutput, ValueError, ValidationError) as exc:
            repair = messages + [
                {"role": "assistant", "content": text[:4000]},
                {"role": "user", "content": f"Your reply was not valid for the required JSON schema ({str(exc)[:400]}). "
                                            "Reply again with ONLY one JSON object that follows the schema exactly."},
            ]
            text2, usage2 = await self.call(provider, repair, **kw)
            total.add(usage2)
            try:
                return model.model_validate(extract_json(text2)), text2, total
            except (BadOutput, ValueError, ValidationError) as exc2:
                raise BadOutput(f"{provider}: invalid output after repair: {str(exc2)[:300]}")

    async def aclose(self) -> None:
        await self.client.aclose()
