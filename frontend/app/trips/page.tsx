"use client";

import clsx from "clsx";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { PlaneIcon } from "@/components/Aircraft";
import { BoardingPass } from "@/components/BoardingPass";
import { RequestsList } from "@/components/Requests";
import { Shell } from "@/components/Shell";
import {
  api, ApiError, DemoTraveller, Traveller, TicketRow, Trip, usePoll, useTravellerId,
} from "@/lib/api";

const MEMBER: Record<string, string> = { gold: "Gold member", silver: "Silver member", regular: "Member" };
const cabin = (c: string) => c.replace("_", " ");
const nice = (d: string | null) => d ? new Date(d + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : "";

// ------------------------------------------------------------------ sign in
function SignInView({ onSignIn }: { onSignIn: (id: string) => void }) {
  const { data: demo } = usePoll<DemoTraveller[]>("/api/travellers/demo", 3_600_000);
  const [id, setId] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async (uid: string) => {
    setBusy(true); setErr(null);
    try { await api<Traveller>(`/api/travellers/${encodeURIComponent(uid.trim())}`); onSignIn(uid.trim().toLowerCase()); }
    catch (e) { setErr(e instanceof ApiError && e.status === 404 ? "We couldn't find that customer ID." : (e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <div className="max-w-3xl mx-auto pt-6">
      <h1 className="text-4xl font-semibold tracking-tight">Manage your trips</h1>
      <p className="mt-2 text-muted text-lg">Cancel, change, add bags or get help with a delayed flight. Most requests are handled while you wait.</p>
      <form className="panel p-5 mt-8 flex flex-col sm:flex-row gap-3" onSubmit={(e) => { e.preventDefault(); if (id.trim()) go(id); }}>
        <input value={id} onChange={(e) => setId(e.target.value)} placeholder="Your customer ID, e.g. isabella_muller_2311"
          className="flex-1 bg-panel-2 border border-line rounded-lg px-4 py-3 outline-none focus:border-agent text-[15px]" />
        <button disabled={busy || !id.trim()} className="btn-shine rounded-lg px-6 py-3 font-medium disabled:opacity-50">
          {busy ? "Checking…" : "Continue"}
        </button>
      </form>
      {err && <div className="mt-3 text-danger text-sm">{err}</div>}

      <div className="mt-10">
        <div className="text-sm text-muted">No account? Try it as one of our demo travellers. They are real customers from a demo airline&apos;s records.</div>
        <div className="mt-4 grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {(demo ?? Array.from({ length: 6 }).map(() => null)).map((t, i) => t ? (
            <button key={t.user_id} onClick={() => go(t.user_id)} disabled={busy}
              className="panel lift text-left p-4 hover:border-agent/60">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-full grid place-items-center font-semibold text-bg"
                  style={{ background: t.membership === "gold" ? "var(--review)" : t.membership === "silver" ? "#c9d3e6" : "var(--info)" }}>
                  {t.name.split(" ").map((w) => w[0]).join("")}
                </div>
                <div className="min-w-0">
                  <div className="font-medium">{t.name}</div>
                  <div className="text-xs text-muted">{MEMBER[t.membership] ?? t.membership}</div>
                </div>
              </div>
              <div className="mt-3 text-xs text-muted">{t.upcoming} upcoming trip{t.upcoming > 1 ? "s" : ""} · next {t.next}</div>
            </button>
          ) : <div key={i} className="panel h-[104px] animate-pulse" />)}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ trips
function TripStatus({ trip }: { trip: Trip }) {
  const [text, color] =
    trip.status === "cancelled" ? ["Cancelled", "var(--faint)"] :
    trip.status === "completed" ? ["Completed", "var(--faint)"] :
    trip.disruption === "cancelled" ? ["Flight cancelled by airline", "var(--danger)"] :
    trip.disruption === "delayed" ? ["Flight delayed", "var(--review)"] : ["Upcoming", "var(--commit)"];
  return <span className="text-[11px] rounded-full border px-2 py-0.5 whitespace-nowrap" style={{ color, borderColor: color }}>{text}</span>;
}

function TripCard({ trip, active, onClick }: { trip: Trip; active: boolean; onClick: () => void }) {
  const first = trip.legs[0];
  return (
    <button onClick={onClick}
      className={clsx("panel lift w-full text-left p-4 flex items-center gap-5", active && "border-agent/70",
        trip.status !== "upcoming" && "opacity-70")}>
      <div className="w-[150px] shrink-0">
        <div className="flex items-center gap-2 text-2xl font-bold tracking-tight">
          {trip.origin}<PlaneIcon className="h-4 w-4 opacity-70" color="var(--agent)" />{trip.destination}
        </div>
        <div className="text-xs text-muted truncate">{trip.origin_city} to {trip.destination_city}</div>
      </div>
      <div className="flex-1 min-w-0 text-sm">
        <div>{nice(trip.first_date)}{first?.departs ? ` · departs ${first.departs}` : ""}</div>
        <div className="text-xs text-muted mt-0.5 capitalize">
          {cabin(trip.cabin)} · {trip.flight_type.replace("_", " ")} · {trip.passengers.length} passenger{trip.passengers.length > 1 ? "s" : ""}
        </div>
      </div>
      <div className="flex flex-col items-end gap-1">
        <TripStatus trip={trip} />
        <span className="mono text-[11px] text-faint">{trip.reservation_id}</span>
      </div>
    </button>
  );
}

type Action = "cancel" | "change" | "cabin" | "bags" | "disruption" | "other";
const ACTIONS: { key: Action; label: string; hint: string }[] = [
  { key: "cancel", label: "Cancel trip", hint: "Get a refund if you qualify" },
  { key: "change", label: "Change flights", hint: "Move to another date or flight" },
  { key: "bags", label: "Add checked bags", hint: "Extra bags for this trip" },
  { key: "cabin", label: "Change cabin", hint: "Upgrade or downgrade" },
  { key: "disruption", label: "Delayed or cancelled flight", hint: "Ask for compensation" },
  { key: "other", label: "Something else", hint: "Describe it in your own words" },
];

function TripPanel({ trip, onAction }: { trip: Trip; onAction: (a: Action) => void }) {
  return (
    <div className="space-y-4">
      <BoardingPass data={{
        reservation: trip.reservation_id, passenger: trip.passengers[0] + (trip.passengers.length > 1 ? ` +${trip.passengers.length - 1}` : ""),
        from: trip.origin, to: trip.destination, flight: trip.legs[0]?.flight_number ?? "—", date: trip.first_date ?? "—", cabin: cabin(trip.cabin),
      }} stamp={trip.status === "cancelled" ? { kind: "cancelled", title: "CANCELLED" } : null} />
      <div className="panel p-4 text-sm space-y-3">
        <div>
          <div className="text-xs text-faint mb-1.5">Flights</div>
          {trip.legs.map((l) => (
            <div key={l.flight_number + l.date} className="flex items-center gap-3 py-1">
              <span className="mono text-xs text-muted w-14">{l.flight_number}</span>
              <span className="flex-1">{l.origin} → {l.destination} · {nice(l.date)}{l.departs ? `, ${l.departs}–${l.arrives}` : ""}</span>
              <span className={clsx("text-xs capitalize", l.status === "cancelled" ? "text-danger" : l.status === "delayed" ? "text-review" : "text-muted")}>
                {l.status === "available" ? "scheduled" : l.status}
              </span>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3 pt-2 border-t border-line">
          <div><div className="text-xs text-faint">Checked bags</div>{trip.bags.total} <span className="text-muted text-xs">({trip.bags.free_allowance} free)</span></div>
          <div><div className="text-xs text-faint">Travel insurance</div>{trip.insurance ? "Yes" : "No"}</div>
          <div className="col-span-2"><div className="text-xs text-faint">Payments</div>
            {trip.payments.map((p, i) => (
              <div key={i} className={p.amount < 0 ? "text-commit" : ""}>{p.amount < 0 ? "Refunded" : "Paid"} ${Math.abs(p.amount).toLocaleString()} · {p.label}</div>
            ))}
          </div>
        </div>
      </div>
      {trip.status === "upcoming" ? (
        <div>
          <div className="text-sm font-medium mb-2">What do you need?</div>
          <div className="grid grid-cols-2 gap-2">
            {ACTIONS.map((a) => (
              <button key={a.key} onClick={() => onAction(a.key)}
                className={clsx("panel lift text-left px-3 py-2.5 hover:border-agent/60",
                  a.key === "disruption" && trip.disruption && "border-review/60")}>
                <div className="text-sm font-medium">{a.label}</div>
                <div className="text-[11px] text-muted">{a.hint}</div>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <button onClick={() => onAction("other")} className="panel lift w-full text-left px-3 py-2.5 hover:border-agent/60">
          <div className="text-sm font-medium">Ask about this trip</div>
          <div className="text-[11px] text-muted">Questions, receipts, anything else</div>
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ request composer
function compose(action: Action, trip: Trip, f: Record<string, string>, payLabel: (id: string) => string): string {
  const ref = `reservation ${trip.reservation_id} (${trip.origin} to ${trip.destination}, ${trip.first_date})`;
  const pay = f.payment ? ` Use my ${payLabel(f.payment)} (payment method ${f.payment}) for any charge.` : "";
  switch (action) {
    case "cancel":
      return `Please cancel ${ref}. Reason: ${f.reason || "change of plans"}.${f.detail ? " " + f.detail : ""}`;
    case "change":
      return `Please change the flights on ${ref} to ${f.date || "[date]"}. I'd like the ${f.pref || "cheapest"} option${f.flight ? `, ideally flight ${f.flight}` : ""}, keeping the same cabin and passengers.${pay}`;
    case "cabin":
      return `Please change the cabin on ${ref} to ${f.cabin || "business"} for all flights.${pay}`;
    case "bags":
      return `Please add ${f.bags || "1"} checked bag${f.bags === "1" || !f.bags ? "" : "s"} to ${ref}.${pay}`;
    case "disruption":
      return `My flight on ${ref} was ${f.what || "delayed"}. I'd like the compensation I'm entitled to.${f.detail ? " " + f.detail : ""}`;
    default:
      return `About ${ref}: ${f.detail || ""}`;
  }
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><div className="text-xs text-muted mb-1">{label}</div>{children}</label>;
}
const inputCls = "w-full bg-panel-2 border border-line rounded-lg px-3 py-2 outline-none focus:border-agent text-sm";

function Composer({ action, trip, me, onClose }: { action: Action; trip: Trip; me: Traveller; onClose: () => void }) {
  const router = useRouter();
  const [f, setF] = useState<Record<string, string>>({});
  const [edited, setEdited] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: string, v: string) => { setF((p) => ({ ...p, [k]: v })); setEdited(null); };
  const payLabel = (id: string) => me.wallet.find((w) => w.id === id)?.label ?? id;
  const generated = compose(action, trip, f, payLabel);
  const message = edited ?? generated;
  const needsPay = action === "change" || action === "cabin" || action === "bags";
  const title = ACTIONS.find((a) => a.key === action)!.label;

  const send = async () => {
    setBusy(true); setErr(null);
    try {
      const text = `${message.trim()} My customer ID is ${me.user_id}.`;
      const r = await api<{ id: string }>("/api/tickets", { method: "POST", body: JSON.stringify({ text, domain: "airline" }),
        headers: { "Idempotency-Key": `${me.user_id}-${trip.reservation_id}-${action}-${text.length}-${Math.floor(Date.now() / 60000)}` } });
      router.push(`/trips/request/?id=${r.id}`);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };

  return (
    <motion.div className="fixed inset-0 z-50 grid place-items-center bg-black/60 backdrop-blur-sm p-4" onClick={onClose}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div className="panel w-full max-w-lg p-5 space-y-4" onClick={(e) => e.stopPropagation()}
        initial={{ y: 16, scale: 0.98 }} animate={{ y: 0, scale: 1 }}>
        <div className="flex items-start gap-3">
          <div>
            <div className="text-lg font-semibold">{title}</div>
            <div className="text-xs text-muted">{trip.origin} → {trip.destination} · {nice(trip.first_date)} · {trip.reservation_id}</div>
          </div>
          <button onClick={onClose} className="ml-auto text-muted hover:text-text text-xl leading-none">×</button>
        </div>

        {action === "cancel" && (
          <Field label="Why are you cancelling?">
            <div className="grid grid-cols-2 gap-2">
              {["change of plans", "I'm unwell", "bad weather", "the airline cancelled my flight", "other"].map((r) => (
                <button key={r} onClick={() => set("reason", r)}
                  className={clsx("rounded-lg border px-3 py-2 text-sm text-left capitalize-first", f.reason === r ? "border-agent bg-agent/10" : "border-line")}>
                  {r[0].toUpperCase() + r.slice(1)}
                </button>
              ))}
            </div>
          </Field>
        )}
        {action === "change" && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="New date"><input type="date" min={me.today.slice(0, 10)} className={inputCls} value={f.date ?? ""} onChange={(e) => set("date", e.target.value)} /></Field>
            <Field label="Preference">
              <select className={inputCls} value={f.pref ?? "cheapest"} onChange={(e) => set("pref", e.target.value)}>
                <option value="cheapest">Cheapest</option><option value="earliest">Earliest</option><option value="latest">Latest</option><option value="nonstop">Nonstop if possible</option>
              </select>
            </Field>
            <Field label="Flight number (optional)"><input className={inputCls} placeholder="e.g. HAT041" value={f.flight ?? ""} onChange={(e) => set("flight", e.target.value.toUpperCase())} /></Field>
          </div>
        )}
        {action === "cabin" && (
          <Field label="New cabin">
            <div className="grid grid-cols-3 gap-2">
              {["basic_economy", "economy", "business"].filter((c) => c !== trip.cabin).map((c) => (
                <button key={c} onClick={() => set("cabin", c)}
                  className={clsx("rounded-lg border px-3 py-2 text-sm capitalize", f.cabin === c ? "border-agent bg-agent/10" : "border-line")}>{cabin(c)}</button>
              ))}
            </div>
          </Field>
        )}
        {action === "bags" && (
          <Field label={`Extra checked bags (you have ${trip.bags.total}; ${trip.bags.free_allowance} are free on this trip)`}>
            <div className="flex items-center gap-3">
              {["1", "2", "3"].map((n) => (
                <button key={n} onClick={() => set("bags", n)}
                  className={clsx("rounded-lg border h-10 w-12 text-sm", (f.bags ?? "1") === n ? "border-agent bg-agent/10" : "border-line")}>+{n}</button>
              ))}
            </div>
          </Field>
        )}
        {action === "disruption" && (
          <Field label="What happened?">
            <div className="grid grid-cols-2 gap-2">
              {["delayed", "cancelled"].map((w) => (
                <button key={w} onClick={() => set("what", w)}
                  className={clsx("rounded-lg border px-3 py-2 text-sm", (f.what ?? "delayed") === w ? "border-agent bg-agent/10" : "border-line")}>
                  My flight was {w}
                </button>
              ))}
            </div>
          </Field>
        )}
        {needsPay && (
          <Field label="Pay any difference with">
            <select className={inputCls} value={f.payment ?? ""} onChange={(e) => set("payment", e.target.value)}>
              <option value="">Choose a payment method</option>
              {me.wallet.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}
            </select>
          </Field>
        )}
        {(action === "other" || action === "cancel" || action === "disruption") && (
          <Field label={action === "other" ? "What do you need?" : "Anything else we should know? (optional)"}>
            <textarea rows={3} className={inputCls + " resize-none"} value={f.detail ?? ""} onChange={(e) => set("detail", e.target.value)}
              placeholder={action === "other" ? "e.g. Please add travel insurance, or correct a passenger's name" : ""} />
          </Field>
        )}

        <Field label="Your request (you can edit it)">
          <textarea rows={3} className={inputCls + " resize-none text-[13px]"} value={message} onChange={(e) => setEdited(e.target.value)} />
        </Field>
        {err && <div className="text-sm text-danger">{err}</div>}
        <div className="flex items-center gap-3">
          <p className="text-[11px] text-muted flex-1">Nothing on your booking changes unless three independent assistants agree and the airline&apos;s rules allow it.</p>
          <button onClick={send} disabled={busy || (action === "other" && !(f.detail ?? "").trim()) || (action === "change" && !f.date)}
            className="btn-shine rounded-lg px-5 py-2.5 font-medium disabled:opacity-50">{busy ? "Sending…" : "Send request"}</button>
        </div>
      </motion.div>
    </motion.div>
  );
}

// ------------------------------------------------------------------ page
export default function TripsPage() {
  const [uid, setUid, ready] = useTravellerId();
  const { data: me, error } = usePoll<Traveller>(uid ? `/api/travellers/${uid}` : null, 20000);
  const { data: requests } = usePoll<TicketRow[]>(uid ? `/api/tickets?domain=airline&limit=50&user_id=${uid}` : null, 5000);
  const [tab, setTab] = useState<"trips" | "requests">("trips");
  const [selected, setSelected] = useState<string | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [showPast, setShowPast] = useState(false);

  useEffect(() => { if (error && uid) setUid(null); }, [error]); // eslint-disable-line react-hooks/exhaustive-deps
  const upcoming = useMemo(() => me?.trips.filter((t) => t.status === "upcoming") ?? [], [me]);
  const past = useMemo(() => me?.trips.filter((t) => t.status !== "upcoming") ?? [], [me]);
  const trip = me?.trips.find((t) => t.reservation_id === selected) ?? upcoming[0] ?? past[0] ?? null;
  const active = (requests ?? []).filter((r) => ["queued", "running", "needs_review", "waiting_quota"].includes(r.status)).length;

  if (!ready) return <Shell><div /></Shell>;
  if (!uid) return <Shell><SignInView onSignIn={(id) => { setUid(id); setSelected(null); }} /></Shell>;

  return (
    <Shell>
      <div className="flex flex-wrap items-end gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">{me ? `Hi ${me.first_name}` : "Loading…"}</h1>
          {me && <div className="text-sm text-muted mt-1">{MEMBER[me.membership] ?? me.membership} · customer ID <span className="mono">{me.user_id}</span></div>}
        </div>
        <div className="ml-auto flex items-center gap-2">
          {(["trips", "requests"] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)}
              className={clsx("rounded-lg px-4 py-2 text-sm border", tab === t ? "border-agent text-text bg-agent/10" : "border-line text-muted hover:text-text")}>
              {t === "trips" ? "My trips" : "My requests"}
              {t === "requests" && active > 0 && <span className="ml-2 rounded-full bg-agent text-bg text-[11px] px-1.5">{active}</span>}
            </button>
          ))}
          <button onClick={() => setUid(null)} className="text-xs text-muted hover:text-text ml-2">Sign out</button>
        </div>
      </div>

      {tab === "requests" ? (
        <div className="mt-6"><RequestsList rows={requests} /></div>
      ) : !me ? (
        <div className="mt-6 panel p-10 text-center text-muted">Loading your trips…</div>
      ) : (
        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_420px] items-start">
          <div className="space-y-3">
            <div className="text-sm text-muted">Upcoming</div>
            {upcoming.length ? upcoming.map((t) => (
              <TripCard key={t.reservation_id} trip={t} active={trip?.reservation_id === t.reservation_id} onClick={() => setSelected(t.reservation_id)} />
            )) : <div className="panel p-6 text-muted text-sm">No upcoming trips.</div>}
            {past.length > 0 && (
              <>
                <button onClick={() => setShowPast(!showPast)} className="text-sm text-muted hover:text-text pt-3">
                  {showPast ? "▾" : "▸"} Past and cancelled trips ({past.length})
                </button>
                {showPast && past.map((t) => (
                  <TripCard key={t.reservation_id} trip={t} active={trip?.reservation_id === t.reservation_id} onClick={() => setSelected(t.reservation_id)} />
                ))}
              </>
            )}
          </div>
          <div className="lg:sticky lg:top-20">{trip && <TripPanel trip={trip} onAction={setAction} />}</div>
        </div>
      )}
      <AnimatePresence>{action && trip && me && <Composer action={action} trip={trip} me={me} onClose={() => setAction(null)} />}</AnimatePresence>
    </Shell>
  );
}
