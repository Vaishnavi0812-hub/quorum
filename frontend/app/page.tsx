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
    why: "Business cabin, nothing flown yet. The agents agree and every policy check passes, so the cancellation is committed and the refund goes out.",
  },
  {
    pass: { reservation: "EHGLP3", passenger: "Evelyn Taylor +1", from: "PHX", to: "JFK", flight: "HAT156", date: "2024-05-17", cabin: "basic economy" },
    ask: "“Cancel it. I was out of town, so the 24 hours don't count.”",
    stamp: { kind: "declined", title: "REFUND DECLINED", sub: "POLICY · CANCEL" },
    refund: { amount: 208, ok: false },
    why: "Basic economy, booked 11 days ago, no insurance. Even if every agent agrees to cancel, the cancellation rule blocks the refund.",
  },
  {
    pass: { reservation: "M05KNL", passenger: "Aarav Garcia", from: "ATL", to: "PHL", flight: "HAT227", date: "2024-05-23", cabin: "business" },
    ask: "“Move me to the cheapest economy flight the next day.”",
    stamp: { kind: "held", title: "HELD AT GATE", sub: "AGENTS DISAGREE" },
    refund: null,
    why: "When the agents pick different flights, nothing is committed. A human sees exactly which fields differ and decides.",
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

export default function Home() {
  return (
    <Shell>
      <section className="relative pt-10 pb-14">
        <div className="relative grid lg:grid-cols-[1fr_480px] items-center gap-10">
          <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: [0.2, 0.8, 0.2, 1] }}>
            <div className="inline-flex items-center gap-2 rounded-full border border-line-2 bg-panel/60 px-3 py-1 text-xs uppercase tracking-[0.2em] text-agent">
              <span className="h-1.5 w-1.5 rounded-full bg-agent live-dot" /> Autonomous airline operations
            </div>
            <h1 className="mt-5 text-5xl md:text-6xl font-semibold tracking-tight leading-[1.05]">
              AI agents run the airline&apos;s back office, <span className="text-gradient">but nothing changes unless they agree and the rules allow it.</span>
            </h1>
            <p className="mt-6 text-lg text-muted max-w-2xl">
              Cancellations, flight changes, upgrades, baggage and compensation requests are resolved end to end.
              Three independent agents each work on their own copy of the booking system. A change is committed only
              when they arrive at the same result and it passes the airline&apos;s fare and refund rules.
            </p>
            <div className="mt-8 flex gap-3">
              <Link href="/console/" className="btn-shine rounded-lg font-medium px-5 py-2.5">Open the operations console</Link>
            </div>
          </motion.div>
          <motion.div initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.8, delay: 0.1, ease: [0.2, 0.8, 0.2, 1] }}>
            <FlightScene className="h-[340px] md:h-[400px]" />
          </motion.div>
        </div>
      </section>

      <section className="pb-16">
        <h2 className="text-xl font-semibold tracking-tight">Every request gets a verdict</h2>
        <div className="mt-6 grid md:grid-cols-3 gap-8">
          {CASES.map((c, i) => <CyclingPass key={c.pass.reservation} c={c} offset={i * 900} />)}
        </div>
      </section>

      <footer className="mt-4 pb-6 text-xs text-faint">
        Airline data and tasks from τ²-bench (Sierra Research, MIT licence). Quorum Air is fictional.
      </footer>
    </Shell>
  );
}
