"use client";

import clsx from "clsx";
import Link from "next/link";
import { ago, CUSTOMER_STATUS, TicketRow } from "@/lib/api";

/** The first sentence of a request, for lists. */
export function requestTitle(text: string, max = 110) {
  const t = text.split(/\n\nAccount details:/)[0].replace(/\s+/g, " ").trim();
  const cut = t.search(/ My customer ID is /);
  const s = cut > 0 ? t.slice(0, cut) : t;
  return s.length > max ? s.slice(0, max - 2) + "…" : s;
}

export function RequestsList({ rows, staff = false }: { rows: TicketRow[] | null; staff?: boolean }) {
  if (!rows) return <div className="panel p-6 text-muted text-sm">Loading…</div>;
  if (!rows.length) return <div className="panel p-6 text-muted text-sm">No requests yet. Pick a trip and tell us what you need.</div>;
  return (
    <div className="panel divide-y divide-line overflow-hidden">
      {rows.map((r) => {
        const st = CUSTOMER_STATUS[r.status] ?? CUSTOMER_STATUS.queued;
        return (
          <Link key={r.id} href={staff ? `/console/?id=${r.id}` : `/trips/request/?id=${r.id}`} className="flex items-center gap-4 px-4 py-3 hover:bg-panel-2">
            <span className={clsx("h-2 w-2 rounded-full shrink-0", (r.status === "running" || r.status === "queued") && "live-dot")} style={{ background: st.color }} />
            <span className="flex-1 min-w-0 text-sm truncate">{requestTitle(r.text)}</span>
            <span className="text-xs whitespace-nowrap" style={{ color: st.color }}>{st.label}</span>
            <span className="text-xs text-faint whitespace-nowrap w-16 text-right">{ago(r.created_at)}</span>
          </Link>
        );
      })}
    </div>
  );
}

