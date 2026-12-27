"use client";

import clsx from "clsx";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api, Cluster, Decision, EntityDiff, QEvent, STATUS, Ticket, TraceStep, useTicketEvents } from "@/lib/api";
import { PlaneIcon } from "./Aircraft";
import { BoardingPass, passFromReservation, Refund, Stamp } from "./BoardingPass";
import { EMPTY_FINGERPRINT, Glyph } from "./Glyph";
import { useOperator } from "./Shell";

type Lane = {
  slot: number; provider: string; model: string; status: string; fingerprint: string | null;
  steps: TraceStep[]; tokens: number; calls: number; error?: string | null;
};

const REFRESH_ON = new Set(["ticket.started", "intake.done", "auth.done", "arbiter.decided", "commit.done",
  "ticket.needs_review", "ticket.no_change", "operator.approved", "operator.rejected", "ticket.failed",
  "ticket.waiting_quota", "ticket.requeued", "commit.stale"]);

const fmt = (v: unknown) => (v === null || v === undefined ? "∅" : typeof v === "object" ? JSON.stringify(v) : String(v));

function lanesFrom(ticket: Ticket | null, events: QEvent[]): Lane[] {
  const assigned = [...events].reverse().find((e) => e.type === "resolvers.assigned")?.payload;
  const lanes: Lane[] = [];
  const n = assigned?.providers?.length ?? ticket?.runs.length ?? 3;
  for (let i = 0; i < n; i++) {
    const run = ticket?.runs.find((r) => r.slot === i);
    const lastAssign = events.filter((e) => e.type === "resolvers.assigned").at(-1);
    const live = events.filter((e) => e.type === "resolver.step" && e.payload.slot === i && (!lastAssign || e.seq > lastAssign.seq))
      .map((e) => e.payload as TraceStep);
    const done = events.filter((e) => e.type === "resolver.done" && e.payload.slot === i).at(-1)?.payload;
    const failover = events.filter((e) => e.type === "resolver.failover" && e.payload.slot === i).at(-1)?.payload;
    lanes.push({
      slot: i,
      provider: run?.provider ?? failover?.to ?? assigned?.providers?.[i] ?? "—",
      model: run?.model ?? assigned?.models?.[i] ?? "",
      status: run?.status ?? done?.status ?? (assigned ? "running" : "idle"),
      fingerprint: run ? run.fingerprint : done?.fingerprint ?? null,
      steps: run?.trace?.length ? run.trace : live,
      tokens: run ? run.tokens_in + run.tokens_out : (done ? done.tokens_in + done.tokens_out : 0),
      calls: run?.llm_calls ?? 0,
      error: done?.error ?? null,
    });
  }
  return lanes;
}

const STEP_COLOR: Record<string, string> = {
  llm: "var(--agent)", lookup: "var(--info)", execute: "var(--commit)", error: "var(--danger)", note: "var(--muted)",
};

function LaneCard({ lane, winner, decided }: { lane: Lane; winner: string | null; decided: boolean }) {
  const inWinner = decided && lane.fingerprint && lane.fingerprint === winner;
  const running = lane.status === "running";
  return (
    <motion.div layout initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }}
      className={clsx("panel relative overflow-hidden p-3 flex gap-3 min-h-[132px] transition-[border-color,box-shadow] duration-500",
        running && "sheen",
        inWinner ? "border-commit/60 winner-glow" : decided && lane.fingerprint ? "border-line-2" : "")}>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 text-xs">
          <span className={clsx("h-2 w-2 rounded-full", running && "live-dot")}
            style={{ background: running ? "var(--agent)" : lane.status === "failed" ? "var(--danger)" : "var(--muted)" }} />
          <span className="font-medium text-text">Agent {lane.slot + 1}</span>
          <span className="text-muted">·</span>
          <span className="mono text-agent">{lane.provider}</span>
          <span className="mono text-faint truncate">{lane.model}</span>
          <span className="ml-auto mono text-faint">{lane.tokens ? `${lane.tokens.toLocaleString()} tok` : ""}</span>
        </div>
        <div className={clsx("flightpath mt-2", running && "cruising")} aria-hidden>
          <span className="plane-dot"
            style={{ left: running ? undefined : lane.status === "idle" ? "0%" : "calc(100% - 14px)" }}>
            <PlaneIcon className="h-3.5 w-3.5" color={inWinner ? "var(--commit)" : lane.status === "failed" ? "var(--danger)" : "var(--agent)"} />
          </span>
        </div>
        <div className="mt-2 space-y-1 max-h-[96px] overflow-y-auto scroll-thin pr-1">
          <AnimatePresence initial={false}>
            {lane.steps.slice(-8).map((s, i) => (
              <motion.div key={`${s.ts}-${i}`} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}
                className="flex items-start gap-2 text-[12px] leading-5">
                <span className="mt-[7px] h-1 w-1 rounded-full shrink-0" style={{ background: STEP_COLOR[s.kind] ?? "var(--muted)" }} />
                <span className="text-muted truncate" title={typeof s.data === "string" ? s.data : JSON.stringify(s.data)?.slice(0, 600)}>
                  <span className="text-text">{s.title}</span>
                  {s.kind === "llm" && (s.data as { reasoning?: string })?.reasoning ? ` — ${(s.data as { reasoning: string }).reasoning}` : ""}
                  {s.kind === "error" ? ` — ${typeof s.data === "string" ? s.data : ""}` : ""}
                </span>
              </motion.div>
            ))}
          </AnimatePresence>
          {!lane.steps.length && <div className="text-xs text-faint">{lane.status === "idle" ? "waiting for intake…" : "thinking…"}</div>}
        </div>
      </div>
      <div className="flex flex-col items-center justify-center gap-1.5 w-[64px] shrink-0">
        <Glyph fp={lane.fingerprint} size={48} dim={decided && !inWinner} />
        <span className="text-[10px] mono text-faint text-center leading-tight">
          {lane.status === "plan" ? lane.fingerprint?.slice(0, 8) : lane.status === "no_action" ? "no change" : lane.status}
        </span>
      </div>
    </motion.div>
  );
}

const OUTCOME: Record<string, { label: string; color: string; blurb: string }> = {
  commit: { label: "COMMITTED", color: "var(--commit)", blurb: "Quorum reached · invariants passed · atomically committed" },
  no_action: { label: "NO CHANGE", color: "var(--info)", blurb: "Resolvers agree nothing should change" },
  escalate: { label: "HUMAN REVIEW", color: "var(--review)", blurb: "No quorum — a human sees exactly where agents diverged" },
  blocked: { label: "BLOCKED", color: "var(--danger)", blurb: "Agents agreed, but a policy invariant failed" },
  approval_required: { label: "APPROVAL", color: "var(--review)", blurb: "Consensus, but the risk tier requires a human" },
};

function Gate({ decision, status }: { decision: Decision | null; status: string }) {
  const o = decision ? OUTCOME[decision.outcome] : null;
  return (
    <div className="panel p-4 h-full flex flex-col">
      <div className="text-xs uppercase tracking-[0.14em] text-faint">Quorum gate</div>
      {!decision ? (
        <div className="flex-1 grid place-items-center text-sm text-muted text-center">
          {status === "waiting_quota" ? "Free model quota exhausted — will resume automatically" :
            status === "failed" ? "Failed" : "Waiting for independent resolutions…"}
        </div>
      ) : (
        <>
          <div className="mt-3 space-y-2">
            {decision.clusters.map((c: Cluster) => (
              <div key={c.fingerprint} className={clsx("flex items-center gap-3 rounded-lg px-2 py-1.5",
                c.fingerprint === decision.winner && "bg-commit/10")}>
                <Glyph fp={c.fingerprint} size={30} />
                <div className="flex gap-1">
                  {Array.from({ length: c.votes }).map((_, i) => <span key={i} className="h-2.5 w-2.5 rounded-full bg-agent" />)}
                </div>
                <span className="text-xs text-muted">{c.votes} vote{c.votes > 1 ? "s" : ""} · {c.kind === "no_change" ? "no change" : `${c.diff.length} entit${c.diff.length === 1 ? "y" : "ies"}`}</span>
              </div>
            ))}
            {decision.abstained.map((a) => (
              <div key={a.slot} className="flex items-center gap-3 px-2 text-xs text-faint">
                <Glyph fp={null} size={30} /> abstained ({a.status})
              </div>
            ))}
          </div>
          <div className="mt-auto pt-4">
            <motion.div initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
              className="rounded-lg border px-3 py-2" style={{ borderColor: o!.color, color: o!.color }}>
              <div className="font-semibold tracking-[0.18em] text-sm">{o!.label}</div>
              <div className="text-xs opacity-80 mt-0.5">{o!.blurb}</div>
            </motion.div>
            <div className="text-xs text-muted mt-2">{decision.reason}</div>
            {decision.policy && <div className="text-[11px] text-faint mt-1 mono">rule: k={decision.policy.k} · {decision.policy.mode} · auto-limit ${decision.policy.auto_commit_limit}</div>}
          </div>
        </>
      )}
    </div>
  );
}

/** What the change does to money and the reservation, read from the structural diff. */
function effects(diff: EntityDiff[]) {
  let cancelled = false, refund = 0, compensation = 0;
  for (const d of diff) {
    for (const c of d.changes) {
      if (d.kind === "reservation" && c.path === "/status" && c.after === "cancelled") cancelled = true;
      if (d.kind === "reservation" && /^\/payment_history\/\d+$/.test(c.path) && c.op === "add") {
        const amt = Number((c.after as { amount?: number })?.amount ?? 0);
        if (amt < 0) refund += -amt;
      }
      if (d.kind === "user" && c.path.startsWith("/payments/certificate_") && c.op === "add")
        compensation += Number((c.after as { amount?: number })?.amount ?? 0);
    }
  }
  return { cancelled, refund, compensation };
}

/** The boarding pass for the reservation this ticket touches, stamped with the gate's verdict. */
function OutcomePass({ ticket }: { ticket: Ticket }) {
  const decision = ticket.decision;
  const cluster = decision?.clusters.find((c) => c.fingerprint === decision.winner) ?? decision?.clusters.find((c) => c.kind === "change");
  const diff = ticket.commit?.diff ?? cluster?.diff ?? [];
  const resDiff = diff.find((d) => d.kind === "reservation");
  const refIds = ((ticket.intake as { reference_ids?: string[] } | null)?.reference_ids ?? []).filter((r) => /^[A-Z0-9]{6}$/.test(r));
  const resId = resDiff?.id ?? refIds[0] ?? null;
  const [doc, setDoc] = useState<Record<string, any> | null>(null);
  useEffect(() => {
    if (!resId) { setDoc(null); return; }
    let alive = true;
    api<{ doc: Record<string, any> }>(`/api/entities/reservation/${encodeURIComponent(resId)}?domain=airline`)
      .then((e) => alive && setDoc(e.doc)).catch(() => alive && setDoc(null));
    return () => { alive = false; };
  }, [resId, ticket.status]);

  // A reservation booked by this ticket exists only in the diff until it is committed.
  const created = resDiff?.changes.find((c) => c.path === "" && c.op === "add")?.after as Record<string, any> | undefined;
  const data = passFromReservation(doc ?? created ?? null, resId ?? "—");
  const fx = effects(diff);
  const failedInv = (decision?.invariants ?? []).filter((i) => !i.passed).map((i) => i.code);

  let stamp: Stamp | null = null;
  let refund: Refund | null = null;
  const running = ["queued", "running"].includes(ticket.status) && !decision;
  const s = ticket.status;
  if (s === "waiting_quota") stamp = { kind: "held", title: "DELAYED", sub: "MODEL QUOTA · AUTO-RESUME" };
  else if (s === "failed") stamp = { kind: "declined", title: "GROUNDED", sub: "PIPELINE ERROR" };
  else if (s === "rejected") stamp = { kind: "declined", title: "REJECTED", sub: "BY OPERATOR" };
  else if (s === "committed" || s === "approved") {
    if (fx.cancelled) stamp = { kind: "cancelled", title: "CANCELLED", sub: fx.refund ? "REFUND ISSUED" : "NO REFUND DUE" };
    else if (fx.compensation) stamp = { kind: "approved", title: "COMPENSATED", sub: `CERTIFICATE $${fx.compensation}` };
    else if (created) stamp = { kind: "approved", title: "BOOKED", sub: "NEW RESERVATION" };
    else stamp = { kind: "approved", title: "APPROVED", sub: "CHANGE COMMITTED" };
    if (fx.refund) refund = { amount: fx.refund, ok: true };
  } else if (decision?.outcome === "blocked") {
    stamp = { kind: "declined", title: fx.refund ? "REFUND DECLINED" : "DECLINED", sub: `POLICY · ${failedInv.join(" · ") || "INVARIANT"}` };
    if (fx.refund) refund = { amount: fx.refund, ok: false };
  } else if (s === "no_change" || decision?.outcome === "no_action") stamp = { kind: "nochange", title: "NO CHANGE", sub: "NOTHING TO DO UNDER POLICY" };
  else if (s === "needs_review") stamp = decision?.outcome === "approval_required"
    ? { kind: "held", title: "HELD AT GATE", sub: "HIGH VALUE · NEEDS APPROVAL" }
    : { kind: "held", title: "HELD AT GATE", sub: "AGENTS DISAGREE" };

  if (!resId && !created) {
    return (
      <div className="panel p-4 h-full grid place-items-center text-center text-sm text-muted">
        <div>
          <PlaneIcon className="h-8 w-8 mx-auto mb-2 opacity-60" color="var(--info)" />
          {running ? "Agents are looking up the booking…" : stamp ? <span className="font-semibold tracking-[0.14em]">{stamp.title}</span> : "No reservation on this ticket"}
          {stamp?.sub && <div className="text-xs text-faint mt-1">{stamp.sub}</div>}
        </div>
      </div>
    );
  }
  return <BoardingPass data={data} scanning={running} stamp={stamp} refund={refund} />;
}

/** Connectors from base state to each universe, and from each universe to the gate. */
function Wires({ lanes, winner, decided }: { lanes: Lane[]; winner: string | null; decided: boolean }) {
  const n = lanes.length || 3;
  return (
    <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 100 100" preserveAspectRatio="none">
      {lanes.map((l, i) => {
        const y = ((i + 0.5) / n) * 100;
        const hot = decided && l.fingerprint && l.fingerprint === winner;
        const running = l.status === "running";
        return (
          <g key={i}>
            <path d={`M 0 50 C 3 50, 3 ${y}, 6 ${y}`} fill="none" stroke="var(--line-2)" strokeWidth="0.35" vectorEffect="non-scaling-stroke" />
            <path d={`M 94 ${y} C 97 ${y}, 97 50, 100 50`} fill="none" vectorEffect="non-scaling-stroke"
              className={clsx(running && "flow")}
              stroke={hot ? "var(--commit)" : running ? "var(--agent)" : "var(--line-2)"} strokeWidth={hot ? 2 : 1.2} />
          </g>
        );
      })}
    </svg>
  );
}

function DiffTable({ diff }: { diff: EntityDiff[] }) {
  if (!diff.length) return <div className="text-sm text-muted">No state change.</div>;
  return (
    <div className="space-y-3">
      {diff.map((d) => (
        <div key={`${d.kind}:${d.id}`}>
          <Link href={`/state/?kind=${d.kind}&id=${encodeURIComponent(d.id)}`} className="text-xs mono text-agent hover:underline">
            {d.kind} {d.id}
          </Link>
          <div className="mt-1 rounded-lg border border-line overflow-hidden">
            {d.changes.map((c, i) => (
              <div key={i} className="grid grid-cols-[minmax(140px,1.1fr)_1fr_1fr] gap-3 px-3 py-1.5 text-[12px] mono border-b border-line last:border-0">
                <span className="text-muted truncate" title={c.path}>{c.path}</span>
                <span className="text-danger/80 truncate" title={fmt(c.before)}>{c.op === "add" ? "" : fmt(c.before)}</span>
                <span className="text-commit truncate" title={fmt(c.after)}>{fmt(c.after)}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function ReviewPanel({ ticket, onDone }: { ticket: Ticket; onDone: () => void }) {
  const d = ticket.decision!;
  const operator = useOperator();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const candidates = d.clusters;
  const act = async (choice: string, override = false) => {
    setBusy(true); setErr(null);
    try {
      await api(`/api/tickets/${ticket.id}/decision`, { method: "POST",
        body: JSON.stringify({ choice, note, override_invariants: override }) });
      onDone();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="panel p-4 border-review/40">
      <div className="flex items-center gap-2">
        <span className="h-2 w-2 rounded-full bg-review" />
        <div className="font-medium">Operator decision required</div>
        <span className="text-xs text-muted ml-2">{d.reason}</span>
      </div>
      {d.divergence.length > 0 && (
        <div className="mt-4">
          <div className="text-xs uppercase tracking-[0.14em] text-faint mb-2">Exactly where the universes diverge</div>
          <div className="rounded-lg border border-line overflow-x-auto">
            <table className="w-full text-[12px] mono">
              <thead><tr className="text-faint text-left">
                <th className="px-3 py-2 font-normal">field</th>
                {candidates.map((c) => <th key={c.fingerprint} className="px-3 py-2"><Glyph fp={c.fingerprint} size={22} /></th>)}
              </tr></thead>
              <tbody>
                {d.divergence.map((row) => (
                  <tr key={row.field} className="border-t border-line">
                    <td className="px-3 py-1.5 text-muted">{row.field}</td>
                    {candidates.map((c) => <td key={c.fingerprint} className="px-3 py-1.5 text-text">{fmt(row.values[c.fingerprint])}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {!operator ? (
        <div className="mt-4 text-sm text-muted">Sign in as an operator (top right) to approve a candidate or reject the ticket.</div>
      ) : (
        <div className="mt-4 space-y-3">
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2}
            placeholder="Decision note — saved as precedent memory for future resolvers"
            className="w-full bg-panel-2 border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-review" />
          <div className="flex flex-wrap gap-2">
            {candidates.map((c) => (
              <button key={c.fingerprint} disabled={busy} onClick={() => act(c.fingerprint)}
                className="flex items-center gap-2 rounded-lg border border-line-2 px-3 py-1.5 text-sm hover:border-commit disabled:opacity-50">
                <Glyph fp={c.fingerprint} size={18} /> Approve {c.kind === "no_change" ? "no change" : "this change"} ({c.votes})
              </button>
            ))}
            <button disabled={busy} onClick={() => act("reject")}
              className="rounded-lg border border-line-2 px-3 py-1.5 text-sm hover:border-danger disabled:opacity-50">Reject ticket</button>
            {d.outcome === "blocked" && d.winner && (
              <button disabled={busy || !note.trim()} onClick={() => act(d.winner!, true)}
                className="rounded-lg border border-danger/50 text-danger px-3 py-1.5 text-sm disabled:opacity-40"
                title="Requires a justification note; recorded in the audit log">Override invariant…</button>
            )}
          </div>
          {err && <div className="text-sm text-danger">{err}</div>}
          <p className="text-xs text-faint">Approval re-executes the stored plan against the current state and commits only if it reproduces exactly the approved fingerprint.</p>
        </div>
      )}
    </div>
  );
}

export function TicketView({ id }: { id: string }) {
  const events = useTicketEvents(id);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [showLog, setShowLog] = useState(false);
  // Refetch the persisted ticket whenever an event changes its stored state.
  const refreshKey = events.filter((e) => REFRESH_ON.has(e.type)).length;

  useEffect(() => {
    let alive = true;
    api<Ticket>(`/api/tickets/${id}`).then((t) => alive && setTicket(t)).catch(() => {});
    return () => { alive = false; };
  }, [id, refreshKey]);

  const lanes = useMemo(() => lanesFrom(ticket, events), [ticket, events]);
  const decision = ticket?.decision ?? null;
  const decided = !!decision;
  const winner = decision?.winner ?? null;
  const shown = decision?.clusters.find((c) => c.fingerprint === (selected ?? winner)) ?? decision?.clusters[0];
  const intake = ticket?.intake as { summary?: string; requests?: string[]; suspicious?: boolean; suspicion_reason?: string; meta?: { provider?: string } } | null;
  const auth = events.filter((e) => e.type === "auth.done").at(-1)?.payload;
  const st = STATUS[ticket?.status ?? "queued"] ?? STATUS.queued;
  const baseVersion = ticket?.commit ? "v → v+1" : "v";

  if (!ticket) return <div className="panel p-10 text-center text-muted">Loading ticket…</div>;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px] items-stretch">
      <div className="panel p-4">
        <div className="flex items-start gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 text-xs text-muted">
              <span className="mono">{ticket.id}</span>
              <span className="rounded-full px-2 py-0.5 border" style={{ color: st.color, borderColor: st.color }}>{st.label}</span>
              {ticket.attempts > 1 && <span className="text-review">attempt {ticket.attempts}</span>}
              {intake?.suspicious && <span className="text-danger">⚠ manipulation signals: {intake.suspicion_reason}</span>}
            </div>
            <p className="mt-2 text-[15px] leading-relaxed whitespace-pre-wrap">{ticket.text}</p>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs [&>*]:min-w-0">
          <div className="rounded-lg bg-panel-2 px-3 py-2">
            <div className="text-faint">Intake {intake?.meta?.provider ? `· ${intake.meta.provider}` : ""}</div>
            <div className="text-text mt-0.5">{intake?.summary ?? "…"}</div>
          </div>
          <div className="rounded-lg bg-panel-2 px-3 py-2">
            <div className="text-faint">Deterministic authentication</div>
            <div className="mt-0.5">{auth ? (auth.user_id ? <span className="text-commit">✓ {auth.user_id} <span className="text-muted">({auth.method})</span></span>
              : <span className="text-danger">✗ {auth.detail}</span>) : "…"}</div>
          </div>
          <div className="rounded-lg bg-panel-2 px-3 py-2">
            <div className="text-faint">Requests</div>
            <div className="text-text mt-0.5 truncate">{intake?.requests?.join(" · ") ?? "…"}</div>
          </div>
        </div>
      </div>
      <div className="pb-10 lg:pb-0"><OutcomePass ticket={ticket} /></div>
      </div>

      <div className="relative grid grid-cols-[92px_minmax(0,1fr)_280px] gap-x-6">
        <div className="relative z-10 flex items-center">
          <div className="panel p-3 w-full text-center">
            <div className="text-[10px] uppercase tracking-[0.14em] text-faint">Base state</div>
            <div className="mono text-sm mt-1">{baseVersion}</div>
            <div className="text-[10px] text-faint mt-1">forked ×{lanes.length}</div>
          </div>
        </div>
        <div className="relative">
          <div className="absolute -left-6 -right-6 inset-y-0"><Wires lanes={lanes} winner={winner} decided={decided} /></div>
          <div className="relative z-10 space-y-3">
            {lanes.map((l) => <LaneCard key={l.slot} lane={l} winner={winner} decided={decided} />)}
          </div>
        </div>
        <div className="relative z-10"><Gate decision={decision} status={ticket.status} /></div>
      </div>

      {ticket.status === "needs_review" && decision && <ReviewPanel ticket={ticket} onDone={() =>
        api<Ticket>(`/api/tickets/${id}`).then(setTicket)} />}

      {decision && decision.clusters.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-4">
          <div className="panel p-4">
            <div className="flex items-center gap-3 mb-3">
              <div className="text-xs uppercase tracking-[0.14em] text-faint">Proposed state change</div>
              <div className="flex gap-1.5 ml-auto">
                {decision.clusters.map((c) => (
                  <button key={c.fingerprint} onClick={() => setSelected(c.fingerprint)}
                    className={clsx("rounded-md p-0.5 border", shown?.fingerprint === c.fingerprint ? "border-agent" : "border-transparent")}>
                    <Glyph fp={c.fingerprint} size={24} />
                  </button>
                ))}
              </div>
            </div>
            {shown && (
              <>
                <DiffTable diff={shown.diff} />
                {shown.plan.length > 0 && (
                  <div className="mt-4">
                    <div className="text-xs text-faint mb-1">Plan that produced it (executed in the sandbox fork)</div>
                    {shown.plan.map((p, i) => (
                      <div key={i} className="mono text-[12px] text-muted"><span className="text-agent">{p.tool}</span>({JSON.stringify(p.args)})</div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
          <div className="space-y-4">
            {decision.invariants && (
              <div className="panel p-4">
                <div className="text-xs uppercase tracking-[0.14em] text-faint mb-2">Policy invariants (deterministic)</div>
                {decision.invariants.map((inv) => (
                  <div key={inv.code} className="flex items-start gap-2 text-[13px] py-1">
                    <span style={{ color: inv.passed ? "var(--commit)" : "var(--danger)" }}>{inv.passed ? "✓" : "✗"}</span>
                    <div><div>{inv.title}</div>{inv.violations.map((v) => <div key={v} className="text-xs text-danger">{v}</div>)}</div>
                  </div>
                ))}
              </div>
            )}
            {ticket.commit && (
              <div className="panel p-4 border-commit/40">
                <div className="text-xs uppercase tracking-[0.14em] text-faint mb-2">Commit receipt</div>
                <div className="mono text-[12px] space-y-1">
                  <div><span className="text-faint">id</span> {ticket.commit.id}</div>
                  <div><span className="text-faint">by</span> {ticket.commit.actor}</div>
                  <div><span className="text-faint">fingerprint</span> {ticket.commit.fingerprint}</div>
                  {Object.entries(ticket.commit.versions).map(([k, v]) => <div key={k}><span className="text-faint">{k}</span> → v{v}</div>)}
                </div>
                <div className="text-[11px] text-faint mt-2">Serializable: committed only because no entity read or written by the winning fork had changed.</div>
              </div>
            )}
            {decision.usage && (
              <div className="panel p-4 text-xs text-muted">
                <div className="text-faint uppercase tracking-[0.14em] mb-1">Cost</div>
                {decision.usage.llm_calls} model calls · {(decision.usage.tokens_in + decision.usage.tokens_out).toLocaleString()} tokens · $0 (free tiers)
              </div>
            )}
          </div>
        </div>
      )}

      {ticket.reply && (
        <div className="panel p-4">
          <div className="text-xs uppercase tracking-[0.14em] text-faint mb-2">Reply to customer {ticket.status === "needs_review" ? "(draft, held until a human decides)" : ""}</div>
          <p className="text-sm whitespace-pre-wrap">{ticket.reply}</p>
        </div>
      )}

      <div className="panel p-4">
        <button onClick={() => setShowLog((s) => !s)} className="text-xs uppercase tracking-[0.14em] text-faint hover:text-text">
          {showLog ? "▾" : "▸"} Execution trace · {events.length} events
        </button>
        {showLog && (
          <div className="mt-3 max-h-[420px] overflow-y-auto scroll-thin mono text-[11px] space-y-1">
            {events.map((e) => (
              <div key={e.seq} className="grid grid-cols-[70px_170px_1fr] gap-2">
                <span className="text-faint">{new Date(e.ts * 1000).toLocaleTimeString()}</span>
                <span className="text-agent">{e.type}</span>
                <span className="text-muted break-all">{JSON.stringify(e.payload)?.slice(0, 400)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
