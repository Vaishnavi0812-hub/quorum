"use client";

import clsx from "clsx";
import { motion } from "motion/react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { humanize, OutcomePass, plainChanges } from "@/components/Outcome";
import { requestTitle } from "@/components/Requests";
import { Shell } from "@/components/Shell";
import { api, CUSTOMER_STATUS, QEvent, ref, Ticket, Traveller, useTicketEvents } from "@/lib/api";

const TERMINAL = new Set(["committed", "no_change", "needs_review", "rejected", "failed"]);
const REFRESH_ON = new Set(["intake.done", "auth.done", "arbiter.decided", "commit.done", "ticket.needs_review",
  "ticket.no_change", "operator.approved", "operator.rejected", "ticket.failed", "ticket.waiting_quota", "ticket.requeued"]);

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!active) return;
    const h = setInterval(() => setNow(Date.now() / 1000), 500);
    return () => clearInterval(h);
  }, [active]);
  return now;
}

type Step = { key: string; title: string; detail?: React.ReactNode; at?: number; state: "done" | "active" | "todo" | "bad" };

function steps(ticket: Ticket, events: QEvent[], labels: Record<string, string>): Step[] {
  const last = (t: string) => [...events].reverse().find((e) => e.type === t);
  const intake = last("intake.done"), auth = last("auth.done"), assigned = last("resolvers.assigned"),
    decided = last("arbiter.decided");
  const done = events.filter((e) => e.type === "resolver.done" && (!assigned || e.seq > assigned.seq));
  const finished = done.filter((e) => e.payload.status !== "skipped").length;
  const skipped = done.length - finished;
  const n = assigned?.payload?.providers?.length ?? 3;
  const t0 = ticket.created_at;
  const end = TERMINAL.has(ticket.status);
  const s: Step[] = [
    { key: "received", title: "Request received", at: 0, state: "done" },
    { key: "understood", title: "Understood what you need", at: intake && intake.ts - t0,
      detail: intake?.payload?.summary ? humanize(intake.payload.summary, labels) : undefined, state: intake ? "done" : "active" },
    { key: "verified", title: auth && !auth.payload.user_id ? "We couldn't verify your account" : "Checked it's your booking",
      at: auth && auth.ts - t0, state: auth ? (auth.payload.user_id ? "done" : "bad") : intake ? "active" : "todo" },
  ];
  if (!auth || auth.payload.user_id) {
    s.push({
      key: "agents", title: `${n} independent assistants are working on it`, at: assigned && assigned.ts - t0,
      detail: assigned ? (
        <span className="flex items-center gap-1.5">
          {Array.from({ length: n }).map((_, i) => {
            const d = done.find((e) => e.payload.slot === i);
            return <span key={i} className={clsx("h-2 w-2 rounded-full", !d && !decided && "live-dot")}
              style={{ background: d ? (d.payload.status === "skipped" ? "var(--faint)" : "var(--commit)") : "var(--agent)" }} />;
          })}
          <span className="ml-1">{finished} of {n} finished{skipped ? `; ${skipped} not needed because the others already agreed` : ""}</span>
        </span>) : "Each one checks your booking on its own, without seeing the others' work.",
      state: decided ? "done" : assigned ? "active" : "todo",
    });
    s.push({ key: "rules", title: "Checked against the airline's rules", at: decided && decided.ts - t0,
      state: decided ? (decided.payload.outcome === "blocked" ? "bad" : "done") : "todo" });
  }
  const final = ticket.status === "committed" ? "Change made" : ticket.status === "no_change" ? "Answer ready"
    : ticket.status === "needs_review" ? "Passed to a specialist" : ticket.status === "rejected" ? "Declined by a specialist"
    : ticket.status === "failed" ? "Something went wrong" : "Done";
  s.push({ key: "final", title: end ? final : "Done", at: end ? ticket.updated_at - t0 : undefined,
    state: end ? (["failed", "rejected"].includes(ticket.status) ? "bad" : "done") : "todo" });
  return s;
}

function Timeline({ items }: { items: Step[] }) {
  return (
    <ol className="relative">
      {items.map((st, i) => (
        <motion.li key={st.key} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.04 }}
          className="relative pl-9 pb-5 last:pb-0">
          {i < items.length - 1 && <span className="absolute left-[11px] top-6 bottom-0 w-px bg-line-2" />}
          <span className={clsx("absolute left-0 top-0.5 h-6 w-6 rounded-full grid place-items-center text-[12px] font-bold border",
            st.state === "done" && "bg-commit/15 border-commit text-commit",
            st.state === "bad" && "bg-danger/15 border-danger text-danger",
            st.state === "active" && "border-agent text-agent live-dot",
            st.state === "todo" && "border-line-2 text-faint")}>
            {st.state === "done" ? "✓" : st.state === "bad" ? "!" : i + 1}
          </span>
          <div className="flex items-baseline gap-3">
            <span className={clsx("text-[15px]", st.state === "todo" ? "text-faint" : "text-text")}>{st.title}</span>
            {st.at !== undefined && st.at !== null && <span className="text-xs mono text-faint">{clock(Math.max(0, st.at))}</span>}
          </div>
          {st.detail && st.state !== "todo" && <div className="text-sm text-muted mt-0.5">{st.detail}</div>}
        </motion.li>
      ))}
    </ol>
  );
}

function Result({ ticket, labels }: { ticket: Ticket; labels: Record<string, string> }) {
  const d = ticket.decision;
  const took = clock(ticket.updated_at - ticket.created_at);
  const diff = ticket.commit?.diff ?? [];
  if (ticket.status === "committed") {
    const lines = plainChanges(diff, labels);
    return (
      <div className="panel p-5 border-commit/50">
        <div className="text-commit text-lg font-semibold">Done, in {took}</div>
        <ul className="mt-3 space-y-1.5">
          {lines.map((l, i) => (
            <li key={i} className="flex items-center gap-2 text-[15px]">
              <span className={l.tone === "money" ? "text-review" : "text-commit"}>{l.tone === "money" ? "$" : "✓"}</span>{l.text}
            </li>
          ))}
        </ul>
        {ticket.reply && <Reply text={humanize(ticket.reply, labels)} />}
      </div>
    );
  }
  if (ticket.status === "no_change") {
    return (
      <div className="panel p-5">
        <div className="text-info text-lg font-semibold">Here&apos;s our answer <span className="text-sm text-muted font-normal">({took})</span></div>
        <div className="text-sm text-muted mt-1">Nothing on your booking was changed.</div>
        {ticket.reply && <Reply text={humanize(ticket.reply, labels)} />}
      </div>
    );
  }
  if (ticket.status === "needs_review") {
    const why =
      d?.reason?.startsWith("authentication failed") ? "We couldn't match this request to your account, so a person will check it." :
      d?.outcome === "blocked" ? "The change that was proposed would break one of the airline's rules, so it was stopped before anything happened. A specialist will look at your request." :
      d?.outcome === "approval_required" ? "This change involves a large amount of money or needs extra care, so a person confirms it before it's made." :
      "Our assistants came up with different answers, so a specialist will decide which one is right.";
    return (
      <div className="panel p-5 border-review/50">
        <div className="text-review text-lg font-semibold">A specialist is looking at this</div>
        <p className="text-[15px] mt-2">{why}</p>
        <p className="text-sm text-muted mt-2">Nothing on your booking has changed yet. This page updates by itself when they&apos;re done.</p>
      </div>
    );
  }
  if (ticket.status === "rejected") {
    return (
      <div className="panel p-5 border-danger/40">
        <div className="text-danger text-lg font-semibold">This request was declined</div>
        <p className="text-sm text-muted mt-2">A specialist reviewed it and decided not to make the change. Your booking is unchanged.</p>
      </div>
    );
  }
  if (ticket.status === "waiting_quota") {
    return (
      <div className="panel p-5 border-review/40">
        <div className="text-review text-lg font-semibold">We&apos;re very busy right now</div>
        <p className="text-sm text-muted mt-2">Your request is saved in the queue and will continue automatically. You can leave this page and come back.</p>
      </div>
    );
  }
  if (ticket.status === "failed") {
    return (
      <div className="panel p-5 border-review/40">
        <div className="text-review text-lg font-semibold">Something went wrong on our side</div>
        <p className="text-sm text-muted mt-2">Your booking has not changed. A specialist can pick this request up from the queue.</p>
      </div>
    );
  }
  return null;
}

function Reply({ text }: { text: string }) {
  return (
    <div className="mt-4 rounded-xl bg-panel-2 border border-line p-4">
      <div className="text-xs text-faint mb-1">Message from Quorum Air</div>
      <p className="text-[15px] leading-relaxed whitespace-pre-wrap">{text}</p>
    </div>
  );
}

export default function RequestPage() {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => { setId(new URLSearchParams(window.location.search).get("id")); }, []);
  const events = useTicketEvents(id);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [missing, setMissing] = useState(false);
  const refreshKey = events.filter((e) => REFRESH_ON.has(e.type)).length;

  useEffect(() => {
    if (!id) return;
    let alive = true;
    const load = () => api<Ticket>(`/api/tickets/${id}`).then((t) => alive && setTicket(t)).catch(() => alive && setMissing(true));
    load();
    const h = setInterval(load, 8000); // also catches a specialist's decision
    return () => { alive = false; clearInterval(h); };
  }, [id, refreshKey]);

  useEffect(() => {
    if (!ticket?.user_id) return;
    api<Traveller>("/api/me/trips")
      .then((t) => setLabels(Object.fromEntries(t.wallet.map((w) => [w.id, w.label])))).catch(() => {});
  }, [ticket?.user_id, ticket?.status]);

  const live = !!ticket && !TERMINAL.has(ticket.status);
  const now = useNow(live);
  if (missing) return <Shell role="customer"><div className="panel p-10 text-center text-muted">We couldn&apos;t find that request.</div></Shell>;
  if (!ticket) return <Shell role="customer"><div className="panel p-10 text-center text-muted">Loading your request…</div></Shell>;
  const st = CUSTOMER_STATUS[ticket.status] ?? CUSTOMER_STATUS.queued;

  return (
    <Shell role="customer">
      <Link href="/trips/" className="text-sm text-muted hover:text-text">← My trips</Link>
      <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,1fr)_400px] items-start">
        <div className="space-y-5">
          <div className="panel p-5">
            <div className="flex items-center gap-3">
              <span className="rounded-full border px-2.5 py-0.5 text-xs" style={{ color: st.color, borderColor: st.color }}>{st.label}</span>
              <span className="ml-auto mono text-sm text-muted">{live ? clock(now - ticket.created_at) : ""}</span>
            </div>
            <p className="mt-3 text-[17px] leading-relaxed">&ldquo;{requestTitle(ticket.text, 600)}&rdquo;</p>
          </div>
          <div className="panel p-5"><Timeline items={steps(ticket, events, labels)} /></div>
          <Result ticket={ticket} labels={labels} />
          <div className="text-xs text-faint">
            Reference {ref(ticket.id)}
          </div>
        </div>
        <div className="lg:sticky lg:top-20"><OutcomePass ticket={ticket} /></div>
      </div>
    </Shell>
  );
}
