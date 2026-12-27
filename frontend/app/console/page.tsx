"use client";

import clsx from "clsx";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { Shell } from "@/components/Shell";
import { TicketView } from "@/components/TicketView";
import { ago, api, DOMAINS, STATUS, TicketRow, useDomain, usePoll } from "@/lib/api";

type Sample = { task_id: string; text: string; expects_change: boolean };
const FILTERS = [
  { key: "all", label: "All" },
  { key: "needs_review", label: "Needs review" },
  { key: "committed", label: "Committed" },
  { key: "running", label: "Active" },
];

function DomainSwitch({ domain, onChange }: { domain: string; onChange: (d: string) => void }) {
  return (
    <div className="panel p-1 flex gap-1" role="tablist" aria-label="Business domain">
      {DOMAINS.map((d) => (
        <button key={d.name} role="tab" aria-selected={domain === d.name} onClick={() => onChange(d.name)}
          className={clsx("relative isolate flex-1 rounded-lg px-3 py-1.5 text-sm transition-colors",
            domain === d.name ? "text-text" : "text-muted hover:text-text")}>
          {domain === d.name && (
            <motion.span layoutId="domain-pill" className="absolute inset-0 -z-10 rounded-lg border border-line-2 bg-panel-2"
              transition={{ type: "spring", stiffness: 420, damping: 34 }} />
          )}
          {d.title}
        </button>
      ))}
    </div>
  );
}

function Composer({ domain, onCreated }: { domain: string; onCreated: (id: string) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { data: samples } = usePoll<Sample[]>(`/api/samples?domain=${domain}`, 3_600_000);
  const info = DOMAINS.find((d) => d.name === domain) ?? DOMAINS[0];
  useEffect(() => { setText(""); setErr(null); }, [domain]);
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api<{ id: string }>("/api/tickets", { method: "POST", body: JSON.stringify({ text, domain }),
        headers: { "idempotency-key": `ui-${crypto.randomUUID()}` } });
      setText(""); onCreated(r.id);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="panel p-4">
      <div className="text-xs uppercase tracking-[0.14em] text-faint">New ticket</div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5}
        placeholder={`Write a support ticket, or pick a real benchmark ticket below. ${info.hint}`}
        className="mt-2 w-full resize-none bg-panel-2 border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-agent" />
      {samples && samples.length > 0 && (
        <div className="mt-2">
          <div className="text-[11px] text-faint mb-1">Real tickets from τ²-bench {domain}:</div>
          <div className="flex flex-wrap gap-1.5">
            {samples.slice(0, 8).map((s) => (
              <button key={s.task_id} onClick={() => setText(s.text)} title={s.text}
                className="text-[11px] mono rounded-md border border-line px-2 py-0.5 text-muted hover:text-text hover:border-agent">
                task {s.task_id}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="mt-3 flex items-center gap-3">
        <button disabled={busy || text.trim().length < 10} onClick={submit}
          className="btn-shine rounded-lg font-medium px-4 py-1.5 text-sm disabled:opacity-40">
          {busy ? "Submitting…" : "Resolve autonomously"}
        </button>
        <span className="text-[11px] text-faint">3 independent agents · runs on free model tiers</span>
      </div>
      {err && <div className="mt-2 text-sm text-danger">{err}</div>}
    </div>
  );
}

export default function ConsolePage() {
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");
  const [domain, setDomain] = useDomain();
  const { data: rows, error } = usePoll<TicketRow[]>(`/api/tickets?limit=100&domain=${domain}`, 3000);
  const switchDomain = (d: string) => {
    if (d === domain) return;
    setDomain(d); setSelected(null);
    window.history.replaceState(null, "", `/console/?d=${d}`);
  };

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("id");
    if (id) setSelected(id);
  }, []);
  const select = (id: string) => {
    setSelected(id);
    window.history.replaceState(null, "", `/console/?d=${domain}&id=${id}`);
  };
  useEffect(() => {
    if (!selected && rows?.length) setSelected(rows[0].id);
  }, [rows, selected]);

  const visible = (rows ?? []).filter((r) => filter === "all" || r.status === filter ||
    (filter === "running" && ["running", "queued", "waiting_quota"].includes(r.status)));
  const reviewCount = (rows ?? []).filter((r) => r.status === "needs_review").length;

  return (
    <Shell wide>
      <div className="grid grid-cols-1 xl:grid-cols-[380px_1fr] gap-5">
        <div className="space-y-4">
          <DomainSwitch domain={domain} onChange={switchDomain} />
          <Composer domain={domain} onCreated={select} />
          <div className="panel">
            <div className="flex items-center gap-1 p-2 border-b border-line">
              {FILTERS.map((f) => (
                <button key={f.key} onClick={() => setFilter(f.key)}
                  className={clsx("text-xs px-2.5 py-1 rounded-md", filter === f.key ? "bg-panel-2 text-text" : "text-muted hover:text-text")}>
                  {f.label}{f.key === "needs_review" && reviewCount ? <span className="ml-1 text-review">{reviewCount}</span> : null}
                </button>
              ))}
            </div>
            <div className="max-h-[calc(100vh-510px)] min-h-[200px] overflow-y-auto scroll-thin">
              {error && <div className="p-4 text-sm text-danger">API unreachable: {error}</div>}
              {rows && !visible.length && <div className="p-6 text-sm text-muted text-center">No tickets here yet. Submit one above.</div>}
              {visible.map((r) => {
                const st = STATUS[r.status] ?? STATUS.queued;
                return (
                  <button key={r.id} onClick={() => select(r.id)}
                    className={clsx("w-full text-left px-4 py-3 border-b border-line last:border-0 hover:bg-panel-2",
                      selected === r.id && "bg-panel-2")}>
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: st.color }} />
                      <span style={{ color: st.color }}>{st.label}</span>
                      {r.votes.length > 0 && <span className="mono text-faint">votes {r.votes.join("·")}</span>}
                      <span className="ml-auto text-faint">{ago(r.created_at)}</span>
                    </div>
                    <div className="mt-1 text-[13px] text-muted line-clamp-2">{r.text}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        <div>{selected ? <TicketView key={selected} id={selected} /> :
          <div className="panel p-16 text-center text-muted">Submit a ticket to watch independent agents resolve it.</div>}</div>
      </div>
    </Shell>
  );
}
