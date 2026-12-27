"use client";

import { useEffect, useRef, useState } from "react";

export const API = process.env.NEXT_PUBLIC_API_BASE ?? "";

export type Provider = {
  name: string; model: string; rpm: number; available: boolean; parked_for_s: number;
  calls: number; failures: number; last_error: string | null;
};
export type Config = {
  workspace: string; resolvers: number; concurrency: number;
  policy: { k: number; mode: string; auto_commit_limit: number };
  providers: Provider[]; invariants: { code: string; title: string }[];
};
export type Change = { op: string; path: string; before: unknown; after: unknown };
export type EntityDiff = { kind: string; id: string; changes: Change[] };
export type Cluster = {
  fingerprint: string; votes: number; slots: number[]; providers: string[]; kind: "change" | "no_change";
  diff: EntityDiff[]; plan: { tool: string; args: Record<string, unknown> }[]; money_moved: number;
};
export type Invariant = { code: string; title: string; passed: boolean; violations: string[] };
export type Decision = {
  outcome: "commit" | "no_action" | "escalate" | "blocked" | "approval_required";
  reason: string; winner: string | null; winner_slot?: number; clusters: Cluster[];
  abstained: { slot: number; provider: string; status: string; reason: string | null }[];
  divergence: { field: string; values: Record<string, unknown> }[];
  invariants?: Invariant[]; voters?: number;
  policy?: { k: number; mode: string; auto_commit_limit: number };
  usage?: { tokens_in: number; tokens_out: number; llm_calls: number };
  commit?: { commit_id: string; versions: Record<string, number> };
};
export type TraceStep = { kind: string; title: string; data: unknown; ts: number };
export type Run = {
  id: string; slot: number; provider: string; model: string; status: string; fingerprint: string | null;
  diff: EntityDiff[]; plan: { tool: string; args: Record<string, unknown> }[]; reply: string; rationale: string;
  trace: TraceStep[]; invariants: Invariant[]; tokens_in: number; tokens_out: number; llm_calls: number; latency_ms: number;
};
export type Ticket = {
  id: string; text: string; status: string; user_id: string | null; reply: string | null; error: string | null;
  intake: Record<string, unknown> | null; decision: Decision | null; runs: Run[]; attempts: number;
  commit: { id: string; fingerprint: string; actor: string; committed_at: number; versions: Record<string, number>; diff: EntityDiff[] } | null;
  created_at: number; updated_at: number; domain?: string;
};
export type TicketRow = {
  id: string; text: string; status: string; user_id: string | null; created_at: number; updated_at: number;
  outcome: string | null; votes: number[]; domain: string;
};
export type DomainInfo = {
  name: string; title: string; kinds: string[]; examples: Record<string, string>;
  invariants: { code: string; title: string }[];
};

export const DOMAINS: { name: string; title: string; hint: string }[] = [
  { name: "retail", title: "Retail", hint: "Orders, returns, exchanges. Identify by email, or name + zip." },
  { name: "airline", title: "Airline", hint: "Bookings, flight changes, cancellations, compensation. Identify by user id." },
];

/** Selected business domain, remembered per browser and shareable through ?d=. */
export function useDomain(): [string, (d: string) => void] {
  const [domain, set] = useState("retail");
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("d");
    const saved = q ?? localStorage.getItem("quorum.domain");
    if (saved && DOMAINS.some((d) => d.name === saved)) set(saved);
  }, []);
  const choose = (d: string) => { set(d); localStorage.setItem("quorum.domain", d); };
  return [domain, choose];
}
export type QEvent = { seq: number; ticket_id: string; ts: number; type: string; payload: any };

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function operatorToken(): string | null {
  return typeof window === "undefined" ? null : localStorage.getItem("quorum.operator");
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json", ...(init.headers as Record<string, string>) };
  const tok = operatorToken();
  if (tok) headers["x-operator-token"] = tok;
  const res = await fetch(`${API}${path}`, { ...init, headers });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).detail ?? msg; } catch { /* non-JSON error */ }
    throw new ApiError(res.status, typeof msg === "string" ? msg : JSON.stringify(msg));
  }
  return res.json() as Promise<T>;
}

/** Poll a resource; `deps` change triggers an immediate refetch. */
export function usePoll<T>(path: string | null, ms: number, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tick = useRef(0);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    const load = () => api<T>(path).then((d) => { if (alive) { setData(d); setError(null); } })
      .catch((e) => alive && setError(e.message));
    load();
    const h = setInterval(load, ms);
    return () => { alive = false; clearInterval(h); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ms, ...deps, tick.current]);
  return { data, error, setData };
}

/** Server-sent event stream for one ticket (history replay + live). */
export function useTicketEvents(id: string | null) {
  const [events, setEvents] = useState<QEvent[]>([]);
  useEffect(() => {
    setEvents([]);
    if (!id) return;
    const es = new EventSource(`${API}/api/tickets/${id}/events`);
    es.onmessage = (m) => {
      const ev = JSON.parse(m.data) as QEvent;
      setEvents((prev) => (prev.some((p) => p.seq === ev.seq) ? prev : [...prev, ev]));
    };
    return () => es.close();
  }, [id]);
  return events;
}

export const STATUS: Record<string, { label: string; color: string }> = {
  queued: { label: "Queued", color: "var(--muted)" },
  running: { label: "Resolving", color: "var(--agent)" },
  committed: { label: "Committed", color: "var(--commit)" },
  no_change: { label: "No change", color: "var(--info)" },
  needs_review: { label: "Needs review", color: "var(--review)" },
  rejected: { label: "Rejected", color: "var(--faint)" },
  failed: { label: "Failed", color: "var(--danger)" },
  waiting_quota: { label: "Waiting for quota", color: "var(--review)" },
};

export function ago(ts: number): string {
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
