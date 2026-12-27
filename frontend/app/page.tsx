"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { ForkScene } from "@/components/ForkScene";
import { Shell } from "@/components/Shell";


export default function Home() {
  return (
    <Shell>
      <section className="relative pt-14 pb-16">
        <div className="absolute inset-0 grid-bg opacity-40 [mask-image:radial-gradient(ellipse_at_top,black,transparent_70%)]" />
        <div className="relative grid lg:grid-cols-[1fr_360px] items-center gap-10">
          <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: [0.2, 0.8, 0.2, 1] }}>
            <div className="inline-flex items-center gap-2 rounded-full border border-line-2 bg-panel/60 px-3 py-1 text-xs uppercase tracking-[0.2em] text-agent">
              <span className="h-1.5 w-1.5 rounded-full bg-agent live-dot" /> Consensus-gated autonomy
            </div>
            <h1 className="mt-5 text-5xl md:text-6xl font-semibold tracking-tight leading-[1.05] max-w-4xl">
              Let AI agents act on your business, <span className="text-gradient">only when they independently agree on what should change.</span>
            </h1>
            <p className="mt-6 text-lg text-muted max-w-2xl">
              Quorum resolves operational tickets end to end, in retail (refunds, exchanges, cancellations) and airline
              operations (flight changes, cancellations, baggage, compensation).
              Every ticket runs in parallel sandboxed universes. The change is committed only when independent agents
              converge on the same state change. When they don&apos;t, that disagreement is precisely where a human is needed.
            </p>
            <div className="mt-8 flex gap-3">
              <Link href="/console/" className="btn-shine rounded-lg font-medium px-5 py-2.5">Open the console</Link>
            </div>
          </motion.div>
          <motion.div className="hidden lg:block" initial={{ opacity: 0, scale: 0.92 }} animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.8, delay: 0.15, ease: [0.2, 0.8, 0.2, 1] }}>
            <ForkScene />
          </motion.div>
        </div>
      </section>

      <footer className="mt-10 pb-6 text-xs text-faint">
        Retail and airline data and tasks from τ²-bench (Sierra Research, MIT licence).
      </footer>
    </Shell>
  );
}
