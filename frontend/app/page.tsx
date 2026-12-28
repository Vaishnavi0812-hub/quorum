"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { BoardingPass, PassData, Refund, Stamp } from "@/components/BoardingPass";
import { FlightScene } from "@/components/FlightScene";
import { Shell } from "@/components/Shell";

// Real reservations from the airline dataset, and the verdict each request gets.
const CASES: { pass: PassData; ask: string; stamp: Stamp; refund: Refund | null; why: string }[] = [
  {
    pass: { reservation: "PGAGLM", passenger: "Mason Gonzalez", from: "LAX", to: "ATL", flight: "HAT090", date: "2024-05-24", cabin: "business" },
    ask: "“Please cancel my trip to Atlanta.”",
    stamp: { kind: "cancelled", title: "CANCELLED", sub: "REFUND ISSUED" },
    refund: { amount: 1574, ok: true },
    why: "Business cabin, nothing flown yet. The assistants agree, the rules allow it, so the trip is cancelled and the refund is on its way.",
  },
  {
    pass: { reservation: "EHGLP3", passenger: "Evelyn Taylor +1", from: "PHX", to: "JFK", flight: "HAT156", date: "2024-05-17", cabin: "basic economy" },
    ask: "“Cancel it. I was out of town, so the 24 hours don't count.”",
    stamp: { kind: "declined", title: "REFUND DECLINED", sub: "POLICY · CANCEL" },
    refund: { amount: 208, ok: false },
    why: "Basic economy, booked 11 days ago, no insurance. The rules don't allow a refund, so none is made, and you're told exactly why.",
  },
  {
    pass: { reservation: "M05KNL", passenger: "Aarav Garcia", from: "ATL", to: "PHL", flight: "HAT227", date: "2024-05-23", cabin: "business" },
    ask: "“Move me to the cheapest economy flight the next day.”",
    stamp: { kind: "held", title: "HELD AT GATE", sub: "AGENTS DISAGREE" },
    refund: null,
    why: "The assistants picked different flights, so nothing changes yet. A specialist sees both options and decides.",
  },
];

/** Each pass loops: agents scan it, then the verdict is stamped on. */
function CyclingPass({ c, offset }: { c: (typeof CASES)[number]; offset: number }) {
  const [phase, setPhase] = useState<"scan" | "stamp">("scan");
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const loop = (p: "scan" | "stamp") => {
      if (!alive) return;
      setPhase(p);
      timer = setTimeout(() => loop(p === "scan" ? "stamp" : "scan"), p === "scan" ? 2600 : 5200);
    };
    timer = setTimeout(() => loop("stamp"), 2600 + offset);
    return () => { alive = false; clearTimeout(timer); };
  }, [offset]);
  return (
    <div className="flex flex-col">
      <div className="text-sm text-muted italic mb-3 min-h-[40px]">{c.ask}</div>
      <BoardingPass data={c.pass} scanning={phase === "scan"} stamp={phase === "stamp" ? c.stamp : null}
        refund={phase === "stamp" ? c.refund : null} />
      <p className="text-[13px] text-muted mt-12 leading-relaxed">{c.why}</p>
    </div>
  );
}

const CAN_DO = [
  ["Cancel a trip", "See straight away whether you get a refund, and where it goes."],
  ["Change flights", "Move to another date or flight. Any fare difference is worked out for you."],
  ["Add checked bags", "Your free allowance is counted; you only pay for the extra bags."],
  ["Change cabin", "Upgrade or downgrade, with the price difference handled."],
  ["Delayed or cancelled flight", "Ask for the compensation you're entitled to."],
  ["Anything else", "Write it in your own words: passengers, insurance, questions."],
];

const HOW = [
  ["Tell us what you need", "Pick your trip and tap an option, or write it in your own words. No forms, no hold music."],
  ["Three assistants check it separately", "Each one works on its own copy of your booking. Your real booking isn't touched while they work."],
  ["Done, or a person steps in", "If they agree and the airline's rules allow it, the change is made and you see exactly what happened. If not, a specialist takes over with everything already laid out."],
];

export default function Home() {
  return (
    <Shell>
      <section className="relative pt-10 pb-14">
        <div className="relative grid lg:grid-cols-[1fr_480px] items-center gap-10">
          <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: [0.2, 0.8, 0.2, 1] }}>
            <div className="inline-flex items-center gap-2 rounded-full border border-line-2 bg-panel/60 px-3 py-1 text-xs uppercase tracking-[0.2em] text-agent">
              <span className="h-1.5 w-1.5 rounded-full bg-agent live-dot" /> Quorum Air help desk
            </div>
            <h1 className="mt-5 text-5xl md:text-6xl font-semibold tracking-tight leading-[1.05]">
              Sort out your flight <span className="text-gradient">while you wait, not on hold.</span>
            </h1>
            <p className="mt-6 text-lg text-muted max-w-2xl">
              Cancel, change flights, add bags or claim compensation. Tell us what you need and watch it get done,
              usually in about a minute. Every change is double-checked against the airline&apos;s rules before it touches your booking.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/trips/" className="btn-shine rounded-lg font-medium px-6 py-3">Manage my trips</Link>
              <Link href="/console/" className="rounded-lg border border-line-2 px-5 py-3 text-muted hover:text-text hover:border-agent">I work at the airline</Link>
            </div>
          </motion.div>
          <motion.div initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.8, delay: 0.1, ease: [0.2, 0.8, 0.2, 1] }}>
            <FlightScene className="h-[340px] md:h-[400px]" />
          </motion.div>
        </div>
      </section>

      <section className="pb-16">
        <h2 className="text-2xl font-semibold tracking-tight">What you can do</h2>
        <div className="mt-6 grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {CAN_DO.map(([t, d]) => (
            <Link key={t} href="/trips/" className="panel lift p-4 hover:border-agent/60">
              <div className="font-medium">{t}</div>
              <div className="text-sm text-muted mt-1">{d}</div>
            </Link>
          ))}
        </div>
      </section>

      <section className="pb-16">
        <h2 className="text-2xl font-semibold tracking-tight">How it works</h2>
        <div className="mt-6 grid md:grid-cols-3 gap-4">
          {HOW.map(([t, d], i) => (
            <div key={t} className="panel p-5">
              <div className="h-8 w-8 rounded-full grid place-items-center bg-agent/15 text-agent font-semibold">{i + 1}</div>
              <div className="mt-3 font-medium">{t}</div>
              <div className="text-sm text-muted mt-1 leading-relaxed">{d}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="pb-16">
        <h2 className="text-2xl font-semibold tracking-tight">You always get a clear answer</h2>
        <p className="text-muted mt-1">Real bookings from our demo airline, and what happens to each request.</p>
        <div className="mt-6 grid md:grid-cols-3 gap-8">
          {CASES.map((c, i) => <CyclingPass key={c.pass.reservation} c={c} offset={i * 900} />)}
        </div>
      </section>

      <footer className="mt-4 pb-6 text-xs text-faint">
        Quorum Air is a demo airline. Its bookings and flights come from τ²-bench (Sierra Research, MIT licence).
      </footer>
    </Shell>
  );
}
