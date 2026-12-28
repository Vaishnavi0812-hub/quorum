"use client";

import clsx from "clsx";
import { motion } from "motion/react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api, Cluster, QEvent, ref, Ticket, Traveller, useTicketEvents } from "@/lib/api";
import { PlaneIcon } from "./Aircraft";
import { humanize, OutcomePass, plainChanges, RULES } from "./Outcome";
import { requestTitle } from "./Requests";

const REFRESH_ON = new Set(["ticket.started", "intake.done", "auth.done", "arbiter.decided", "commit.done",
  "ticket.needs_review", "ticket.no_change", "operator.approved", "operator.rejected", "ticket.failed",
  "ticket.waiting_quota", "ticket.requeued", "commit.stale", "resolver.done"]);

export const STAFF_STATUS: Record<string, { label: string; color: string }> = {
  queued: { label: "Waiting to start", color: "var(--muted)" },
  running: { label: "Assistants working", color: "var(--agent)" },
  committed: { label: "Done", color: "var(--commit)" },
  no_change: { label: "Answered, no change", color: "var(--info)" },
  needs_review: { label: "Needs your decision", color: "var(--review)" },
  rejected: { label: "Declined", color: "var(--faint)" },
  failed: { label: "Couldn't be processed", color: "var(--danger)" },
  waiting_quota: { label: "Paused, assistants busy", color: "var(--review)" },
};

const OPTION_COLORS = ["var(--commit)", "var(--info)", "var(--review)"];
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const people = (slots: number[]) => {
  const n = slots.map((s) => s + 1);
  return n.length === 1 ? `assistant ${n[0]}` : `assistants ${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
};

type Helper = { slot: number; state: "waiting" | "working" | "done" | "skipped" | "failed"; option: number | null; text: string | null };

function helpers(ticket: Ticket, events: QEvent[], optionOf: (fp: string | null) => number | null): Helper[] {
  const assigned = [...events].reverse().find((e) => e.type === "resolvers.assigned");
  const n = assigned?.payload?.providers?.length ?? (ticket.runs.length || 3);
  return Array.from({ length: n }).map((_, i) => {
    const run = ticket.runs.find((r) => r.slot === i);
    const done = events.filter((e) => e.type === "resolver.done" && e.payload.slot === i && (!assigned || e.seq > assigned.seq)).at(-1)?.payload;
    const status: string = run?.status ?? done?.status ?? (assigned ? "running" : "waiting");
    const live = events.filter((e) => e.type === "resolver.step" && e.payload.slot === i && e.payload.kind === "llm")
      .map((e) => e.payload.data?.reasoning as string | undefined).filter(Boolean).at(-1) ?? null;
    const state: Helper["state"] = status === "running" ? "working" : status === "waiting" ? "waiting"
      : status === "skipped" ? "skipped" : status === "failed" || status === "escalate" ? "failed" : "done";
    return { slot: i, state, option: optionOf(run?.fingerprint ?? done?.fingerprint ?? null), text: run?.rationale || live };
  });
}

function HelperCard({ h, option }: { h: Helper; option: Cluster | null }) {
  const color = h.option !== null ? OPTION_COLORS[h.option % 3] : "var(--line-2)";
  return (
    <motion.div layout className={clsx("panel p-4 flex flex-col gap-2 min-h-[150px]", h.state === "working" && "sheen")}
      style={h.option !== null ? { borderColor: `color-mix(in oklab, ${color} 55%, transparent)` } : undefined}>
      <div className="flex items-center gap-2">
        <span className="font-medium">Assistant {h.slot + 1}</span>
        <span className="ml-auto text-xs" style={{ color: h.state === "failed" ? "var(--danger)" : h.state === "working" ? "var(--agent)" : "var(--muted)" }}>
          {{ waiting: "Waiting", working: "Working…", done: "Finished", skipped: "Not needed", failed: "Couldn't finish" }[h.state]}
        </span>
      </div>
      <div className={clsx("flightpath", h.state === "working" && "cruising")} aria-hidden>
        <span className="plane-dot" style={{ left: h.state === "working" ? undefined : h.state === "waiting" ? "0%" : "calc(100% - 14px)" }}>
          <PlaneIcon className="h-3.5 w-3.5" color={h.option !== null ? color : h.state === "failed" ? "var(--danger)" : "var(--agent)"} />
        </span>
      </div>
      {h.option !== null && (
        <div className="text-xs font-semibold" style={{ color }}>
          Option {String.fromCharCode(65 + h.option)}: {option?.kind === "no_change" ? "no change" : "change the booking"}
        </div>
      )}
      <p className="text-[13px] text-muted leading-relaxed line-clamp-4">
        {h.state === "skipped" ? "Stopped early because two assistants had already agreed." :
          h.text ? humanize(h.text) : h.state === "working" ? "Reviewing the booking…" : h.state === "waiting" ? "Starts once the request is understood." : ""}
      </p>
    </motion.div>
  );
}

function explain(t: Ticket, labels: Record<string, string>): { text: string; tone: string } {
  const d = t.decision;
  if (!d) {
    if (t.status === "waiting_quota") return { text: "The assistants are busy right now. This request is paused and will continue by itself.", tone: "var(--review)" };
    if (t.status === "failed") return { text: "Something went wrong while processing this request. You can run it again.", tone: "var(--danger)" };
    return { text: "The assistants are working on this request.", tone: "var(--agent)" };
  }
  const win = d.clusters.find((c) => c.fingerprint === d.winner);
  const who = win ? (win.votes === d.clusters.reduce((a, c) => a + c.votes, 0) && win.votes >= 3 ? "All three assistants" : `${win.votes === 2 ? "Two" : String(win.votes)} assistants`) : "";
  if (d.reason?.startsWith("authentication failed")) {
    return { text: d.reason.includes("different customer")
      ? "The request mentions a different customer than the account that sent it, so nothing was done."
      : "We couldn't tell which customer this request is about, so nothing was done.", tone: "var(--review)" };
  }
  if (t.status === "rejected") return { text: "A staff member declined this request. Nothing on the booking changed.", tone: "var(--faint)" };
  if (t.commit && t.commit.actor !== "quorum") return { text: `Approved by ${t.commit.actor}. The change has been made.`, tone: "var(--commit)" };
  switch (d.outcome) {
    case "commit": return { text: `${who} agreed on the same change and every airline rule passed, so it was made automatically.`, tone: "var(--commit)" };
    case "no_action": return { text: `${who} agreed that nothing should change, so the customer was sent an explanation.`, tone: "var(--info)" };
    case "blocked": return { text: `${who} agreed, but the change breaks an airline rule, so it was stopped before anything happened.`, tone: "var(--danger)" };
    case "approval_required": {
      const amount = win?.money_moved ? ` It moves $${Math.round(win.money_moved).toLocaleString()}.` : "";
      return { text: d.reason?.includes("manipulative")
        ? `${who} agreed, but the request looks like it may be pushing for something the customer isn't entitled to, so a person must approve it.`
        : `${who} agreed, but large amounts always need a person's approval.${amount}`, tone: "var(--review)" };
    }
    default:
      return { text: d.clusters.length > 1 ? "The assistants proposed different things, so a person needs to choose."
        : "No assistant could complete this request, so a person needs to handle it.", tone: "var(--review)" };
  }

}

function Rules({ t }: { t: Ticket }) {
  const inv = t.decision?.invariants;
  if (!inv?.length) return null;
  return (
    <div className="panel p-4">
      <div className="text-sm font-medium mb-2">Airline rules checked</div>
      <ul className="space-y-1.5">
        {inv.map((i) => (
          <li key={i.code} className="text-sm">
            <span className={i.passed ? "text-commit" : "text-danger"}>{i.passed ? "✓" : "✗"}</span>{" "}
            <span className={i.passed ? "text-muted" : "text-text"}>{RULES[i.code] ?? i.title}</span>
            {!i.passed && i.violations.map((v, k) => <div key={k} className="text-xs text-danger/90 ml-5 mt-0.5">{humanize(v)}</div>)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Review({ t, labels, onDone }: { t: Ticket; labels: Record<string, string>; onDone: () => void }) {
  const d = t.decision!;
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const act = async (choice: string, override = false) => {
    setBusy(true); setErr(null);
    try {
      await api(`/api/tickets/${t.id}/decision`, { method: "POST", body: JSON.stringify({ choice, note, override_invariants: override }) });
      onDone();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="panel p-5 border-review/50">
      <div className="text-lg font-semibold text-review">Your decision</div>
      <p className="text-sm text-muted mt-1">Pick the option that's right for the customer, or decline the request. The booking is checked again before any change is made.</p>
      <div className="mt-4 grid md:grid-cols-2 gap-3">
        {d.clusters.map((c, i) => {
          const lines = plainChanges(c.diff, labels);
          return (
            <div key={c.fingerprint} className="rounded-xl border p-4" style={{ borderColor: `color-mix(in oklab, ${OPTION_COLORS[i % 3]} 50%, transparent)` }}>
              <div className="text-sm font-semibold" style={{ color: OPTION_COLORS[i % 3] }}>Option {String.fromCharCode(65 + i)}</div>
              <div className="text-xs text-muted">Suggested by {people(c.slots)}</div>
              <ul className="mt-2 space-y-1 text-sm">
                {c.kind === "no_change" ? <li>Make no change and explain why to the customer</li> : lines.map((l, k) => <li key={k}>• {l.text}</li>)}
              </ul>
              <button disabled={busy} onClick={() => act(c.fingerprint, d.outcome === "blocked" && c.fingerprint === d.winner && !!note.trim())}
                className="mt-3 w-full rounded-lg border border-line-2 py-2 text-sm hover:border-commit disabled:opacity-50">
                Approve option {String.fromCharCode(65 + i)}
              </button>
            </div>
          );
        })}
      </div>
      <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2}
        placeholder="Note for the record. It's also remembered for similar requests in future."
        className="mt-4 w-full bg-panel-2 border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-review" />
      {d.outcome === "blocked" && <p className="text-xs text-muted mt-1">This change breaks an airline rule. To approve it anyway, write the reason in the note first.</p>}
      <div className="mt-3 flex items-center gap-3">
        <button disabled={busy} onClick={() => act("reject")} className="rounded-lg border border-line-2 px-4 py-2 text-sm hover:border-danger disabled:opacity-50">
          Decline the request
        </button>
        {err && <span className="text-sm text-danger">{err}</span>}
      </div>
    </div>
  );
}

export function TicketView({ id }: { id: string }) {
  const events = useTicketEvents(id);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [customer, setCustomer] = useState<Traveller | null>(null);
  const refreshKey = events.filter((e) => REFRESH_ON.has(e.type)).length;

  const load = () => api<Ticket>(`/api/tickets/${id}`).then(setTicket).catch(() => {});
  useEffect(() => { load(); }, [id, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!ticket?.user_id) return;
    api<Traveller>(`/api/travellers/${ticket.user_id}`).then(setCustomer).catch(() => setCustomer(null));
  }, [ticket?.user_id, ticket?.status]);

  const labels = useMemo(() => Object.fromEntries((customer?.wallet ?? []).map((w) => [w.id, w.label])), [customer]);
  const optionOf = useMemo(() => {
    const order = ticket?.decision?.clusters.map((c) => c.fingerprint)
      ?? [...new Set((ticket?.runs ?? []).map((r) => r.fingerprint).filter(Boolean) as string[])];
    return (fp: string | null) => (fp && order.includes(fp) ? order.indexOf(fp) : null);
  }, [ticket]);

  if (!ticket) return <div className="panel p-10 text-center text-muted">Loading request…</div>;
  const st = STAFF_STATUS[ticket.status] ?? STAFF_STATUS.queued;
  const d = ticket.decision;
  const hs = helpers(ticket, events, optionOf);
  const why = explain(ticket, labels);
  const intake = ticket.intake as { summary?: string; suspicious?: boolean; suspicion_reason?: string } | null;
  const finished = !["queued", "running"].includes(ticket.status);
  const changes = ticket.commit ? plainChanges(ticket.commit.diff, labels) : [];

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px] items-stretch">
        <div className="panel p-5">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="rounded-full border px-2.5 py-0.5 text-xs" style={{ color: st.color, borderColor: st.color }}>{st.label}</span>
            <span className="text-muted">Reference {ref(ticket.id)}</span>
            {finished && <span className="text-muted">· handled in {clock(ticket.updated_at - ticket.created_at)}</span>}
          </div>
          <div className="mt-3 text-sm text-muted">
            {customer ? (
              <>From <Link href={`/state/?kind=user&id=${customer.user_id}`} className="text-text hover:text-agent">{customer.first_name} {customer.last_name}</Link>
                {" "}· {customer.membership} member</>
            ) : "Customer not identified yet"}
          </div>
          <p className="mt-2 text-[16px] leading-relaxed">&ldquo;{humanize(requestTitle(ticket.text, 1200), labels)}&rdquo;</p>
          {intake?.summary && <div className="mt-3 text-sm text-muted"><span className="text-faint">In short:</span> {humanize(intake.summary, labels)}</div>}
          {intake?.suspicious && (
            <div className="mt-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
              This request may be trying to get something the customer isn&apos;t entitled to. {intake.suspicion_reason ? humanize(intake.suspicion_reason) : ""}
            </div>
          )}
        </div>
        <div className="pb-10 lg:pb-0"><OutcomePass ticket={ticket} /></div>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        {hs.map((h) => <HelperCard key={h.slot} h={h} option={h.option !== null ? d?.clusters[h.option] ?? null : null} />)}
      </div>

      <div className="panel p-5" style={{ borderColor: `color-mix(in oklab, ${why.tone} 45%, transparent)` }}>
        <div className="text-sm font-medium" style={{ color: why.tone }}>What happened</div>
        <p className="mt-1 text-[15px]">{why.text}</p>
        {changes.length > 0 && (
          <ul className="mt-3 space-y-1">
            {changes.map((l, i) => <li key={i} className="text-[15px]"><span className="text-commit">✓</span> {l.text}</li>)}
          </ul>
        )}
      </div>

      {ticket.status === "needs_review" && d && d.clusters.length > 0 && <Review t={ticket} labels={labels} onDone={load} />}

      <div className="grid gap-4 lg:grid-cols-2 items-start">
        <Rules t={ticket} />
        {ticket.reply && ticket.status !== "needs_review" && (
          <div className="panel p-4">
            <div className="text-sm font-medium mb-1">Message sent to the customer</div>
            <p className="text-[14px] text-muted leading-relaxed whitespace-pre-wrap">{humanize(ticket.reply, labels)}</p>
          </div>
        )}
      </div>

      {["failed", "needs_review", "rejected", "no_change"].includes(ticket.status) && (
        <button onClick={() => api(`/api/tickets/${ticket.id}/rerun`, { method: "POST" }).then(load).catch(() => {})}
          className="text-xs text-muted hover:text-text">Run this request again</button>
      )}
    </div>
  );
}
