"use client";

import clsx from "clsx";
import { PlaneIcon } from "./Aircraft";

export const CITY: Record<string, string> = {
  SFO: "San Francisco", JFK: "New York", LAX: "Los Angeles", ORD: "Chicago", DFW: "Dallas", DEN: "Denver",
  SEA: "Seattle", ATL: "Atlanta", MIA: "Miami", BOS: "Boston", PHX: "Phoenix", IAH: "Houston", LAS: "Las Vegas",
  MCO: "Orlando", EWR: "Newark", CLT: "Charlotte", MSP: "Minneapolis", DTW: "Detroit", PHL: "Philadelphia", LGA: "LaGuardia",
};

export type PassData = {
  reservation: string; passenger: string; from: string; to: string; flight: string; date: string; cabin: string;
};
export type StampKind = "approved" | "cancelled" | "declined" | "held" | "nochange";
export type Stamp = { kind: StampKind; title: string; sub?: string };
export type Refund = { amount: number; ok: boolean };

const STAMP_COLOR: Record<StampKind, string> = {
  approved: "#0f9e74", cancelled: "#d23b5a", declined: "#d23b5a", held: "#b98400", nochange: "#2f78c4",
};

/** Build pass fields from a reservation document (tau2 airline shape). */
export function passFromReservation(doc: Record<string, any> | null | undefined, fallbackId = "—"): PassData {
  const flights = (doc?.flights ?? []) as { flight_number: string; date: string }[];
  const pax = (doc?.passengers ?? []) as { first_name: string; last_name: string }[];
  return {
    reservation: doc?.reservation_id ?? fallbackId,
    passenger: pax.length ? `${pax[0].first_name} ${pax[0].last_name}${pax.length > 1 ? ` +${pax.length - 1}` : ""}` : "—",
    from: doc?.origin ?? "···",
    to: doc?.destination ?? "···",
    flight: flights[0]?.flight_number ?? "—",
    date: flights[0]?.date ?? "—",
    cabin: (doc?.cabin ?? "—").replace("_", " "),
  };
}

/**
 * A boarding pass that shows what happened to a reservation.
 * scanning = agents are still working (three beams, one per independent agent);
 * stamp = the verdict, slammed onto the pass; a cancellation tears the stub off;
 * refund = a refund chip that either goes out or bounces back.
 */
export function BoardingPass({ data, stamp, scanning = false, refund = null, className = "" }: {
  data: PassData; stamp?: Stamp | null; scanning?: boolean; refund?: Refund | null; className?: string;
}) {
  const color = stamp ? STAMP_COLOR[stamp.kind] : undefined;
  return (
    <div className={clsx("pass-wrap", className)}>
      <div key={stamp ? `${stamp.kind}-${stamp.title}` : "none"}
        className={clsx("pass", stamp && "thud", stamp?.kind === "cancelled" && "torn")}>
        <div className="pass-body">
          <div className="pass-band flex items-center gap-2 px-3 text-[10px] font-semibold tracking-[0.2em] text-white/90">
            <PlaneIcon className="h-3.5 w-3.5" color="#ffb37a" /> QUORUM AIR
            <span className="ml-auto font-normal text-white/60">BOARDING PASS</span>
          </div>
          <div className="px-4 pt-3 pb-4">
            <div className="flex items-end justify-between">
              <div>
                <div className="text-3xl font-extrabold tracking-tight leading-none">{data.from}</div>
                <div className="text-[10px] text-[color:var(--ink)]/60 mt-1">{CITY[data.from] ?? ""}</div>
              </div>
              <div className="flex-1 mx-3 mb-4 relative h-3">
                <div className="absolute inset-x-0 top-1/2 border-t border-dashed border-[color:var(--ink)]/30" />
                <PlaneIcon className="absolute left-1/2 -translate-x-1/2 -top-0.5 h-4 w-4" color="var(--ink)" />
              </div>
              <div className="text-right">
                <div className="text-3xl font-extrabold tracking-tight leading-none">{data.to}</div>
                <div className="text-[10px] text-[color:var(--ink)]/60 mt-1">{CITY[data.to] ?? ""}</div>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2">
              <Field label="Passenger" value={data.passenger} />
              <Field label="Flight" value={data.flight} mono />
              <Field label="Date" value={data.date} mono />
              <Field label="Cabin" value={data.cabin} />
            </div>
          </div>
          {scanning && (
            <div className="absolute inset-0 overflow-hidden rounded-t-[16px] pointer-events-none">
              {["var(--agent)", "var(--info)", "var(--review)"].map((c, i) => (
                <span key={c} className="scan" style={{ color: c, "--d": `${i * -0.8}s` } as React.CSSProperties} />
              ))}
            </div>
          )}
          {stamp && (
            <div className="stamp text-[13px]" style={{ color }}>
              {stamp.title}
              {stamp.sub && <div className="text-[9px] tracking-[0.12em] font-bold mt-0.5">{stamp.sub}</div>}
            </div>
          )}
        </div>
        <div className="pass-stub px-4 py-2.5 flex items-center gap-3">
          <div>
            <div className="pass-label">Reservation</div>
            <div className="mono text-sm font-semibold">{data.reservation}</div>
          </div>
          <div className="barcode flex-1" />
          {refund && (
            <div className={clsx("mono text-[11px] font-semibold rounded-md px-1.5 py-0.5 border",
              refund.ok ? "refund-fly" : "refund-bounce line-through")}
              style={{ color: refund.ok ? "#0f9e74" : "#d23b5a", borderColor: "currentColor" }}>
              ${refund.amount.toLocaleString()}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Field({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="pass-label">{label}</div>
      <div className={clsx("text-[13px] font-semibold truncate capitalize", mono && "mono normal-case")}>{value}</div>
    </div>
  );
}
