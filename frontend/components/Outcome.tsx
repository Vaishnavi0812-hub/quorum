"use client";

import { useEffect, useState } from "react";
import { api, EntityDiff, Ticket } from "@/lib/api";
import { PlaneIcon } from "./Aircraft";
import { BoardingPass, passFromReservation, Refund, Stamp } from "./BoardingPass";

/** What the change does to money and the reservation, read from the structural diff. */
export function effects(diff: EntityDiff[]) {
  let cancelled = false, refund = 0, compensation = 0;
  for (const d of diff) {
    for (const c of d.changes) {
      if (d.kind === "reservation" && c.path === "/status" && c.after === "cancelled") cancelled = true;
      if (d.kind === "reservation" && /^\/payment_history\/\d+$/.test(c.path) && c.op === "add") {
        const amt = Number((c.after as { amount?: number })?.amount ?? 0);
        if (amt < 0) refund += -amt;
      }
      if (d.kind === "user" && c.path.startsWith("/payment_methods/certificate_") && c.op === "add")
        compensation += Number((c.after as { amount?: number })?.amount ?? 0);
    }
  }
  return { cancelled, refund, compensation };
}

/** The boarding pass for the reservation this ticket touches, stamped with the gate's verdict. */
export function OutcomePass({ ticket }: { ticket: Ticket }) {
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
    else {
      const paths = new Set(diff.filter((d) => d.kind === "reservation").flatMap((d) => d.changes.map((c) => c.path.split("/")[1])));
      const title = paths.has("flights") ? "REBOOKED" : paths.has("cabin") ? "CABIN CHANGED" : paths.has("total_baggages") ? "BAGS ADDED"
        : paths.has("passengers") ? "UPDATED" : paths.has("insurance") ? "INSURED" : "CONFIRMED";
      stamp = { kind: "approved", title, sub: ticket.commit && ticket.commit.actor !== "quorum" ? "APPROVED BY A SPECIALIST" : "CONFIRMED" };
    }
    if (fx.refund) refund = { amount: fx.refund, ok: true };
  } else if (decision?.outcome === "blocked") {
    stamp = { kind: "declined", title: fx.refund ? "REFUND DECLINED" : "DECLINED", sub: `POLICY · ${failedInv.join(" · ") || "INVARIANT"}` };
    if (fx.refund) refund = { amount: fx.refund, ok: false };
  } else if (s === "no_change" || decision?.outcome === "no_action") stamp = { kind: "nochange", title: "NO CHANGE", sub: "SEE OUR ANSWER" };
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


const money = (n: number) => `$${Math.abs(n).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

/**
 * The change, described the way a traveller would: what happened to the trip and where money went.
 * `labels` maps payment ids to names such as "Visa card ending 3014".
 */
export function plainChanges(diff: EntityDiff[], labels: Record<string, string> = {}): { text: string; tone: "good" | "money" | "neutral" }[] {
  const out: { text: string; tone: "good" | "money" | "neutral" }[] = [];
  const label = (pid: string) => labels[pid] ?? pid.replace(/_\d+$/, "").replace("_", " ");
  for (const d of diff) {
    if (d.kind === "reservation") {
      const created = d.changes.find((c) => c.path === "" && c.op === "add")?.after as Record<string, any> | undefined;
      if (created) {
        out.push({ text: `New booking ${d.id}: ${created.origin} → ${created.destination}, ${String(created.cabin).replace("_", " ")}`, tone: "good" });
        for (const p of created.payment_history ?? []) out.push({ text: `Charged ${money(p.amount)} to ${label(p.payment_id)}`, tone: "money" });
        continue;
      }
      let flights = false, passengers = false;
      for (const c of d.changes) {
        if (c.path === "/status" && c.after === "cancelled") out.push({ text: `Trip ${d.id} cancelled`, tone: "good" });
        else if (/^\/payment_history\/\d+$/.test(c.path) && c.op === "add") {
          const p = c.after as { payment_id: string; amount: number };
          out.push(p.amount < 0
            ? { text: `Refund of ${money(p.amount)} to ${label(p.payment_id)}`, tone: "money" }
            : { text: `Charged ${money(p.amount)} to ${label(p.payment_id)}`, tone: "money" });
        } else if (c.path === "/cabin") out.push({ text: `Cabin changed from ${String(c.before).replace("_", " ")} to ${String(c.after).replace("_", " ")}`, tone: "good" });
        else if (c.path === "/total_baggages") out.push({ text: `Checked bags: ${c.before} → ${c.after}`, tone: "good" });
        else if (c.path === "/insurance") out.push({ text: c.after === "yes" ? "Travel insurance added" : "Travel insurance removed", tone: "good" });
        else if (c.path.startsWith("/flights")) flights = true;
        else if (c.path.startsWith("/passengers")) passengers = true;
      }
      if (flights) out.push({ text: `Flights on ${d.id} changed`, tone: "good" });
      if (passengers) out.push({ text: `Passenger details on ${d.id} updated`, tone: "good" });
    } else if (d.kind === "user") {
      for (const c of d.changes) {
        if (c.path.startsWith("/payment_methods/certificate_") && c.op === "add")
          out.push({ text: `Travel certificate of ${money(Number((c.after as { amount: number }).amount))} added to your account`, tone: "money" });
      }
    }
  }
  return out;
}

/** Replace payment-method ids in free text with their names ("Visa card ending 3014"). */
export function humanize(text: string, labels: Record<string, string> = {}): string {
  return text
    .replace(/\b(credit_card|gift_card|certificate)_\d+\b/g, (id, kind: string) =>
      labels[id] ?? (kind === "credit_card" ? "card" : kind === "gift_card" ? "gift card" : "travel certificate"))
    .replace(/(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}/g, "$1 $2")
    .replace(/\b[a-z]+_[a-z_]*[a-z]\b/g, (w) => w.replace(/_/g, " "))
    .replace(/[`{}]/g, "");
}

/** The airline's rules, in the words staff use. */
export const RULES: Record<string, string> = {
  SCOPE: "Only this customer's own bookings are changed",
  IMMUTABLE: "Route, trip type, insurance and passengers stay as booked, and payment records are never rewritten",
  CANCEL: "Cancellation is allowed: booked in the last 24 hours, flight cancelled by the airline, business cabin, or insured",
  CHANGE: "Flight change is allowed: not basic economy, same route, no cabin change after a flight has been flown",
  BAGS: "Bags can only be added, and extra bags are charged correctly for the membership",
  BOOKING: "New booking: up to 5 passengers and valid payment methods from the customer's wallet",
  COMPENSATION: "Compensation only for eligible customers with a real cancellation or delay, at the set amount",
  MONEY: "Refunds never exceed what was paid, and wallet balances add up",
};
