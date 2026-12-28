"use client";

import clsx from "clsx";
import Link from "next/link";
import { useEffect, useState } from "react";
import { BoardingPass, CITY, passFromReservation } from "@/components/BoardingPass";
import { plainChanges } from "@/components/Outcome";
import { RequestsList } from "@/components/Requests";
import { Shell } from "@/components/Shell";
import { api, ApiError, EntityDiff, TicketRow, Traveller, usePoll } from "@/lib/api";

type Commit = { id: string; ticket_id: string; actor: string; committed_at: number; version: number; diff: EntityDiff[] };
type Entity = { kind: string; id: string; version: number; doc: Record<string, any>; commits: Commit[] };
type Kind = "user" | "reservation" | "flight";

const MEMBER: Record<string, string> = { gold: "Gold", silver: "Silver", regular: "Regular" };
const cabin = (c: string) => String(c).replace("_", " ");

/** Guess what was typed: HAT123 is a flight, six capitals or digits a booking, anything else a customer ID. */
function detect(q: string): [Kind, string] {
  const t = q.trim();
  if (/^hat\d{3}$/i.test(t)) return ["flight", t.toUpperCase()];
  if (/^[A-Z0-9]{6}$/i.test(t)) return ["reservation", t.toUpperCase()];
  return ["user", t.toLowerCase()];
}

function History({ commits, labels = {} }: { commits: Commit[]; labels?: Record<string, string> }) {
  return (
    <div className="panel p-4">
      <div className="text-sm font-medium mb-2">History of changes</div>
      {!commits.length && <div className="text-sm text-muted">No changes since the record was created.</div>}
      <ol className="space-y-3">
        {commits.map((c) => {
          const lines = plainChanges(c.diff, labels);
          return (
            <li key={c.id} className="text-sm border-l-2 border-line-2 pl-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <span>{new Date(c.committed_at * 1000).toLocaleString()}</span>
                <span>·</span>
                <span>{c.actor === "quorum" ? "made automatically (assistants agreed)" : `approved by ${c.actor}`}</span>
              </div>
              {(lines.length ? lines.map((l) => l.text) : ["Record updated"]).map((t, i) => <div key={i}>{t}</div>)}
              <Link href={`/console/?id=${c.ticket_id}`} className="text-xs text-agent hover:underline">request {c.ticket_id}</Link>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Raw({ entity }: { entity: Entity }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="panel p-4">
      <button onClick={() => setOpen(!open)} className="text-xs text-muted hover:text-text">
        {open ? "▾" : "▸"} Raw record (version {entity.version}, for audits)
      </button>
      {open && <pre className="mt-3 text-[12px] mono text-muted overflow-auto scroll-thin max-h-[480px]">{JSON.stringify(entity.doc, null, 2)}</pre>}
    </div>
  );
}

function CustomerView({ entity, open }: { entity: Entity; open: (k: Kind, id: string) => void }) {
  const u = entity.doc;
  const { data: tr } = usePoll<Traveller>(`/api/travellers/${entity.id}`, 30000);
  const { data: reqs } = usePoll<TicketRow[]>(`/api/tickets?domain=airline&limit=20&user_id=${entity.id}`, 10000);
  const labels = Object.fromEntries((tr?.wallet ?? []).map((w) => [w.id, w.label]));
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_400px] items-start">
      <div className="space-y-4">
        <div className="panel p-5">
          <div className="flex items-center gap-4">
            <div className="h-12 w-12 rounded-full grid place-items-center font-semibold text-bg text-lg"
              style={{ background: u.membership === "gold" ? "var(--review)" : u.membership === "silver" ? "#c9d3e6" : "var(--info)" }}>
              {u.name.first_name[0]}{u.name.last_name[0]}
            </div>
            <div>
              <div className="text-xl font-semibold">{u.name.first_name} {u.name.last_name}</div>
              <div className="text-sm text-muted">{MEMBER[u.membership] ?? u.membership} member · <span className="mono">{u.user_id}</span></div>
            </div>
          </div>
          <div className="mt-4 grid sm:grid-cols-3 gap-3 text-sm">
            <div className="min-w-0"><div className="text-xs text-faint">Email</div><div className="truncate" title={u.email}>{u.email}</div></div>
            <div><div className="text-xs text-faint">Date of birth</div>{u.dob}</div>
            <div><div className="text-xs text-faint">Address</div>{u.address.city}, {u.address.state}</div>
          </div>
          <div className="mt-4">
            <div className="text-xs text-faint mb-1.5">Wallet</div>
            <div className="flex flex-wrap gap-2">
              {(tr?.wallet ?? []).map((w) => <span key={w.id} className="rounded-md border border-line px-2 py-1 text-xs">{w.label}</span>)}
            </div>
          </div>
        </div>
        <div className="panel p-4">
          <div className="text-sm font-medium mb-2">Trips</div>
          {!tr && <div className="text-sm text-muted">Loading…</div>}
          <div className="divide-y divide-line">
            {tr?.trips.map((t) => (
              <button key={t.reservation_id} onClick={() => open("reservation", t.reservation_id)}
                className="w-full flex items-center gap-4 py-2.5 text-left hover:bg-panel-2 rounded px-2">
                <span className="mono text-sm w-16">{t.reservation_id}</span>
                <span className="flex-1 text-sm">{t.origin} → {t.destination} · {t.first_date} · <span className="capitalize">{cabin(t.cabin)}</span></span>
                <span className={clsx("text-xs capitalize", t.status === "upcoming" ? (t.disruption ? "text-review" : "text-commit") : "text-faint")}>
                  {t.status === "upcoming" && t.disruption ? `flight ${t.disruption}` : t.status}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="space-y-4">
        <div>
          <div className="text-sm font-medium mb-2">Requests</div>
          <RequestsList rows={reqs} />
        </div>
        <History commits={entity.commits} labels={labels} />
        <Raw entity={entity} />
      </div>
    </div>
  );
}

function BookingView({ entity, open }: { entity: Entity; open: (k: Kind, id: string) => void }) {
  const r = entity.doc;
  const [labels, setLabels] = useState<Record<string, string>>({});
  useEffect(() => {
    api<Traveller>(`/api/travellers/${r.user_id}`).then((t) => setLabels(Object.fromEntries(t.wallet.map((w) => [w.id, w.label])))).catch(() => {});
  }, [r.user_id]);
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_400px] items-start">
      <div className="space-y-4">
        <div className="panel p-5 text-sm space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="text-xl font-semibold">{r.origin} → {r.destination}</div>
            <span className="text-muted">{CITY[r.origin]} to {CITY[r.destination]} · <span className="capitalize">{cabin(r.cabin)}</span> · {r.flight_type.replace("_", " ")}</span>
            <span className={clsx("ml-auto rounded-full border px-2 py-0.5 text-xs", r.status === "cancelled" ? "text-danger border-danger" : "text-commit border-commit")}>
              {r.status === "cancelled" ? "Cancelled" : "Active"}
            </span>
          </div>
          <div>
            <div className="text-xs text-faint mb-1">Booked by</div>
            <button onClick={() => open("user", r.user_id)} className="mono text-agent hover:underline">{r.user_id}</button>
            <span className="text-muted"> on {String(r.created_at).replace("T", " ")}</span>
          </div>
          <div>
            <div className="text-xs text-faint mb-1">Flights</div>
            {r.flights.map((f: any) => (
              <button key={f.flight_number + f.date} onClick={() => open("flight", f.flight_number)}
                className="w-full flex gap-3 py-1 hover:bg-panel-2 rounded text-left">
                <span className="mono text-xs text-muted w-14">{f.flight_number}</span>
                <span className="flex-1">{f.origin} → {f.destination} · {f.date}</span>
                <span className="text-muted">${f.price}</span>
              </button>
            ))}
          </div>
          <div className="grid sm:grid-cols-3 gap-3">
            <div><div className="text-xs text-faint">Passengers</div>{r.passengers.map((p: any) => `${p.first_name} ${p.last_name}`).join(", ")}</div>
            <div><div className="text-xs text-faint">Checked bags</div>{r.total_baggages} ({r.nonfree_baggages} paid)</div>
            <div><div className="text-xs text-faint">Travel insurance</div>{r.insurance === "yes" ? "Yes" : "No"}</div>
          </div>
          <div>
            <div className="text-xs text-faint mb-1">Payments</div>
            {r.payment_history.map((p: any, i: number) => (
              <div key={i} className={p.amount < 0 ? "text-commit" : ""}>
                {p.amount < 0 ? "Refunded" : "Paid"} ${Math.abs(p.amount).toLocaleString()} · {labels[p.payment_id] ?? p.payment_id}
              </div>
            ))}
          </div>
        </div>
        <History commits={entity.commits} labels={labels} />
      </div>
      <div className="space-y-4">
        <BoardingPass data={passFromReservation(r, entity.id)}
          stamp={r.status === "cancelled" ? { kind: "cancelled", title: "CANCELLED" } : null} />
        <Raw entity={entity} />
      </div>
    </div>
  );
}

const TODAY = "2024-05-15"; // the demo airline's "today"

function FlightView({ entity }: { entity: Entity }) {
  const f = entity.doc;
  const [past, setPast] = useState(false);
  const all = Object.entries(f.dates as Record<string, any>).sort(([a], [b]) => a.localeCompare(b));
  const dates = past ? all : all.filter(([d]) => d >= TODAY);
  return (
    <div className="space-y-4">
      <div className="panel p-5">
        <div className="text-xl font-semibold">{f.flight_number} · {f.origin} → {f.destination}</div>
        <div className="text-sm text-muted mt-1">{CITY[f.origin]} to {CITY[f.destination]} · departs {f.scheduled_departure_time_est.slice(0, 5)}, arrives {f.scheduled_arrival_time_est.slice(0, 5)} (EST)</div>
      </div>
      <div className="panel overflow-hidden">
        <div className="grid grid-cols-[110px_110px_1fr_1fr_1fr] gap-2 px-4 py-2 text-xs text-faint border-b border-line">
          <span>Date</span><span>Status</span><span>Basic economy</span><span>Economy</span><span>Business</span>
        </div>
        <div className="max-h-[520px] overflow-y-auto scroll-thin">
          {dates.map(([d, x]) => (
            <div key={d} className="grid grid-cols-[110px_110px_1fr_1fr_1fr] gap-2 px-4 py-1.5 text-sm border-b border-line last:border-0">
              <span className="mono">{d}</span>
              <span className={clsx("capitalize", x.status === "cancelled" ? "text-danger" : x.status === "delayed" ? "text-review" : x.status === "available" ? "text-commit" : "text-muted")}>
                {x.status === "available" ? "on sale" : x.status}
              </span>
              {(["basic_economy", "economy", "business"] as const).map((c) => (
                <span key={c} className="text-muted">{x.prices ? `$${x.prices[c]} · ${x.available_seats[c]} seat${x.available_seats[c] === 1 ? "" : "s"} left` : "—"}</span>
              ))}
            </div>
          ))}
        </div>
        <button onClick={() => setPast(!past)} className="w-full text-xs text-muted hover:text-text py-2 border-t border-line">
          {past ? "Hide past dates" : `Show past dates (${all.length - dates.length})`}
        </button>
      </div>
      <History commits={entity.commits} />
      <Raw entity={entity} />
    </div>
  );
}

export default function LookupPage() {
  const [q, setQ] = useState("");
  const [entity, setEntity] = useState<Entity | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const open = async (kind: Kind, id: string, push = true) => {
    setErr(null); setBusy(true); setQ(id);
    try {
      setEntity(await api<Entity>(`/api/entities/${kind}/${encodeURIComponent(id)}?domain=airline`));
      if (push) window.history.replaceState(null, "", `/state/?kind=${kind}&id=${encodeURIComponent(id)}`);
    } catch (e) {
      setEntity(null);
      setErr(e instanceof ApiError && e.status === 404 ? `Nothing found for "${id}".` : (e as Error).message);
    } finally { setBusy(false); }
  };
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const k = p.get("kind") as Kind | null, i = p.get("id");
    if (k && i) open(k, i, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Shell>
      <h1 className="text-2xl font-semibold tracking-tight">Lookup</h1>
      <p className="text-sm text-muted mt-1">Find a customer, a booking or a flight. Every change shows which request made it and who approved it.</p>
      <form className="mt-5 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (q.trim()) open(...detect(q)); }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Customer ID (mia_li_3668), booking reference (4WQ150) or flight number (HAT170)"
          className="flex-1 bg-panel-2 border border-line rounded-lg px-4 py-2.5 text-sm outline-none focus:border-agent" />
        <button disabled={busy} className="btn-shine rounded-lg px-5 text-sm font-medium disabled:opacity-60">{busy ? "Searching…" : "Search"}</button>
      </form>
      {err && <div className="mt-3 text-sm text-danger">{err}</div>}
      <div className="mt-5">
        {entity?.kind === "user" && <CustomerView entity={entity} open={open} />}
        {entity?.kind === "reservation" && <BookingView entity={entity} open={open} />}
        {entity?.kind === "flight" && <FlightView entity={entity} />}
        {!entity && !err && (
          <div className="flex flex-wrap gap-2 text-sm">
            <span className="text-muted">Try:</span>
            {([["user", "mia_li_3668"], ["reservation", "PGAGLM"], ["flight", "HAT170"]] as [Kind, string][]).map(([k, i]) => (
              <button key={i} onClick={() => open(k, i)} className="mono rounded-md border border-line px-2 py-0.5 hover:border-agent">{i}</button>
            ))}
          </div>
        )}
      </div>
    </Shell>
  );
}
