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

// ---------------------------------------------------------------- traveller app
export type Leg = {
  flight_number: string; origin: string; destination: string; date: string; price: number;
  status: string; departs?: string; arrives?: string;
};
export type Trip = {
  reservation_id: string; status: "upcoming" | "completed" | "cancelled";
  origin: string; destination: string; origin_city: string; destination_city: string;
  flight_type: string; cabin: string; first_date: string | null; legs: Leg[]; passengers: string[];
  bags: { total: number; paid: number; free_allowance: number }; insurance: boolean;
  booked_at: string; booked_today: boolean; paid: number; refunded: number;
  payments: { label: string; amount: number }[]; disruption: string | null;
};
export type Traveller = {
  user_id: string; first_name: string; last_name: string; membership: string; today: string;
  wallet: { id: string; label: string; source: string }[]; trips: Trip[];
};
export type DemoTraveller = { user_id: string; name: string; membership: string; upcoming: number; next: string };

const TRAVELLER_KEY = "quorum.traveller";
export function useTravellerId(): [string | null, (id: string | null) => void, boolean] {
  const [id, setId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => { setId(localStorage.getItem(TRAVELLER_KEY)); setReady(true); }, []);
  const set = (v: string | null) => {
    if (v) localStorage.setItem(TRAVELLER_KEY, v); else localStorage.removeItem(TRAVELLER_KEY);
    setId(v);
  };
  return [id, set, ready];
}

/** Where the traveller stands, in plain words. */
export const CUSTOMER_STATUS: Record<string, { label: string; color: string }> = {
  queued: { label: "Received", color: "var(--muted)" },
  running: { label: "Working on it", color: "var(--agent)" },
  committed: { label: "Done", color: "var(--commit)" },
  no_change: { label: "Answered", color: "var(--info)" },
  needs_review: { label: "With a specialist", color: "var(--review)" },
  rejected: { label: "Declined", color: "var(--danger)" },
  failed: { label: "Delayed", color: "var(--review)" },
  waiting_quota: { label: "In the queue", color: "var(--review)" },
};
