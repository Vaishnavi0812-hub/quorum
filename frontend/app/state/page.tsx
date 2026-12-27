"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Shell } from "@/components/Shell";
import { ago, api } from "@/lib/api";

type Entity = {
  kind: string; id: string; version: number; doc: Record<string, unknown>;
  commits: { id: string; ticket_id: string; actor: string; committed_at: number; version: number }[];
};

export default function StatePage() {
  const [kind, setKind] = useState("order");
  const [id, setId] = useState("");
  const [entity, setEntity] = useState<Entity | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = async (k: string, i: string) => {
    setErr(null); setEntity(null);
    try { setEntity(await api<Entity>(`/api/entities/${k}/${encodeURIComponent(i.trim())}`)); }
    catch (e) { setErr((e as Error).message); }
  };
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const k = q.get("kind"), i = q.get("id");
    if (k && i) { setKind(k); setId(i); load(k, i); }
  }, []);

  return (
    <Shell>
      <h1 className="text-2xl font-semibold tracking-tight">Committed state</h1>
      <p className="text-sm text-muted mt-1">The system of record. Entities change only through validated commits; every version bump links to the ticket that caused it.</p>
      <form className="mt-5 flex gap-2" onSubmit={(e) => { e.preventDefault(); load(kind, id); }}>
        <select value={kind} onChange={(e) => setKind(e.target.value)} className="bg-panel-2 border border-line rounded-lg px-3 py-2 text-sm">
          <option value="order">order</option><option value="user">user</option><option value="product">product</option>
        </select>
        <input value={id} onChange={(e) => setId(e.target.value)} placeholder={kind === "order" ? "#W2611340" : kind === "user" ? "james_li_5688" : "9523456873"}
          className="flex-1 bg-panel-2 border border-line rounded-lg px-3 py-2 text-sm mono outline-none focus:border-agent" />
        <button className="rounded-lg bg-agent text-bg px-4 text-sm font-medium">Inspect</button>
      </form>
      {err && <div className="mt-4 text-sm text-danger">{err}</div>}
      {entity && (
        <div className="mt-5 grid lg:grid-cols-[1fr_320px] gap-4">
          <div className="panel p-4">
            <div className="flex items-center gap-2 text-sm"><span className="mono text-agent">{entity.kind} {entity.id}</span>
              <span className="ml-auto mono text-xs text-muted">version {entity.version}</span></div>
            <pre className="mt-3 text-[12px] mono text-muted overflow-auto scroll-thin max-h-[600px]">{JSON.stringify(entity.doc, null, 2)}</pre>
          </div>
          <div className="panel p-4">
            <div className="text-xs uppercase tracking-[0.14em] text-faint mb-2">Commit history</div>
            {!entity.commits.length && <div className="text-sm text-muted">Unchanged since seeding (v1).</div>}
            {entity.commits.map((c) => (
              <Link key={c.id} href={`/console/?id=${c.ticket_id}`} className="block rounded-lg px-2 py-2 hover:bg-panel-2">
                <div className="text-sm">v{c.version} <span className="text-muted">by {c.actor}</span></div>
                <div className="text-xs text-faint mono">{c.ticket_id} · {ago(c.committed_at)}</div>
              </Link>
            ))}
          </div>
        </div>
      )}
    </Shell>
  );
}
