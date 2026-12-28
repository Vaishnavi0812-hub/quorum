"use client";

import clsx from "clsx";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { requestTitle } from "@/components/Requests";
import { Shell } from "@/components/Shell";
import { STAFF_STATUS, TicketView } from "@/components/TicketView";
import { ago, api, TicketRow, usePoll } from "@/lib/api";

const FILTERS = [
  { key: "needs_review", label: "Needs your decision" },
  { key: "active", label: "In progress" },
  { key: "done", label: "Handled" },
  { key: "all", label: "All" },
];

function LogRequest({ onCreated, onClose }: { onCreated: (id: string) => void; onClose: () => void }) {
  const [who, setWho] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api<{ id: string }>("/api/tickets", {
        method: "POST", body: JSON.stringify({ text, domain: "airline", customer_id: who.trim() }),
        headers: { "idempotency-key": `staff-${crypto.randomUUID()}` } });
      onCreated(r.id); onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <motion.div className="fixed inset-0 z-50 grid place-items-center bg-black/60 backdrop-blur-sm p-4" onClick={onClose}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div className="panel w-full max-w-lg p-5 space-y-4" onClick={(e) => e.stopPropagation()} initial={{ y: 16 }} animate={{ y: 0 }}>
        <div className="flex items-start">
          <div>
            <div className="text-lg font-semibold">Log a request for a customer</div>
            <div className="text-sm text-muted">For requests that come in by phone, chat or email.</div>
          </div>
          <button onClick={onClose} className="ml-auto text-muted hover:text-text text-xl leading-none">×</button>
        </div>
        <label className="block">
          <div className="text-sm mb-1">Customer email or customer ID</div>
          <input value={who} onChange={(e) => setWho(e.target.value)} placeholder="e.g. mia.li3818@example.com"
            className="w-full bg-panel-2 border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-agent" />
        </label>
        <label className="block">
          <div className="text-sm mb-1">What does the customer need?</div>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4}
            placeholder="e.g. Cancel booking 4WQ150, the customer's plans changed."
            className="w-full resize-none bg-panel-2 border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-agent" />
        </label>
        {err && <div className="text-sm text-danger">{err}</div>}
        <div className="flex justify-end">
          <button disabled={busy || !who.trim() || text.trim().length < 10} onClick={submit}
            className="btn-shine rounded-lg font-medium px-5 py-2 text-sm disabled:opacity-40">{busy ? "Sending…" : "Send to the assistants"}</button>
        </div>
      </motion.div>
    </motion.div>
  );
}

function Console() {
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");
  const [logging, setLogging] = useState(false);
  const { data: rows, error } = usePoll<TicketRow[]>("/api/tickets?limit=150&domain=airline", 4000);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("id");
    if (id) setSelected(id);
  }, []);
  const select = (id: string) => { setSelected(id); window.history.replaceState(null, "", `/console/?id=${id}`); };
  useEffect(() => { if (!selected && rows?.length) setSelected(rows[0].id); }, [rows, selected]);

  const isActive = (s: string) => ["running", "queued", "waiting_quota"].includes(s);
  const visible = (rows ?? []).filter((r) => filter === "all" || (filter === "needs_review" && r.status === "needs_review")
    || (filter === "active" && isActive(r.status)) || (filter === "done" && !isActive(r.status) && r.status !== "needs_review"));
  const count = (k: string) => (rows ?? []).filter((r) => k === "needs_review" ? r.status === "needs_review"
    : k === "active" ? isActive(r.status) : k === "done" ? !isActive(r.status) && r.status !== "needs_review" : true).length;
  const auto = (rows ?? []).filter((r) => r.status === "committed" || r.status === "no_change").length;

  return (
    <>
      <div className="flex flex-wrap items-end gap-4 mb-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Customer requests</h1>
          <p className="text-sm text-muted mt-1">
            {rows ? <>{count("needs_review")} waiting for your decision · {count("active")} in progress · {auto} handled without staff</> : "Loading…"}
          </p>
        </div>
        <button onClick={() => setLogging(true)} className="ml-auto btn-shine rounded-lg px-4 py-2 text-sm font-medium">Log a request</button>
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-[380px_minmax(0,1fr)] gap-5">
        <div className="panel self-start">
          <div className="flex flex-wrap items-center gap-1 p-2 border-b border-line">
            {FILTERS.map((f) => (
              <button key={f.key} onClick={() => setFilter(f.key)}
                className={clsx("text-xs px-2.5 py-1 rounded-md", filter === f.key ? "bg-panel-2 text-text" : "text-muted hover:text-text")}>
                {f.label} <span className={f.key === "needs_review" && count(f.key) ? "text-review" : "text-faint"}>{rows ? count(f.key) : ""}</span>
              </button>
            ))}
          </div>
          <div className="max-h-[calc(100vh-240px)] min-h-[200px] overflow-y-auto scroll-thin">
            {error && <div className="p-4 text-sm text-danger">{error}</div>}
            {rows && !visible.length && <div className="p-6 text-sm text-muted text-center">Nothing here right now.</div>}
            {visible.map((r) => {
              const st = STAFF_STATUS[r.status] ?? STAFF_STATUS.queued;
              return (
                <button key={r.id} onClick={() => select(r.id)}
                  className={clsx("w-full text-left px-4 py-3 border-b border-line last:border-0 hover:bg-panel-2", selected === r.id && "bg-panel-2")}>
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className={clsx("h-1.5 w-1.5 rounded-full", isActive(r.status) && "live-dot")} style={{ background: st.color }} />
                    <span style={{ color: st.color }}>{st.label}</span>
                    <span className="ml-auto text-faint">{ago(r.created_at)}</span>
                  </div>
                  <div className="mt-1 text-[13px] text-muted line-clamp-2">{requestTitle(r.text, 160)}</div>
                </button>
              );
            })}
          </div>
        </div>
        <div>{selected ? <TicketView key={selected} id={selected} /> :
          <div className="panel p-16 text-center text-muted">No requests yet.</div>}</div>
      </div>
      <AnimatePresence>{logging && <LogRequest onCreated={select} onClose={() => setLogging(false)} />}</AnimatePresence>
    </>
  );
}

export default function ConsolePage() {
  return <Shell role="staff" wide><Console /></Shell>;
}
