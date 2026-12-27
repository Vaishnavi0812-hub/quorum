"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { ForkScene } from "@/components/ForkScene";
import { Shell } from "@/components/Shell";
import { Tilt } from "@/components/Tilt";
import { usePoll } from "@/lib/api";
import { EvalSummary, headline } from "@/lib/eval";

const STEPS = [
  { n: "01", t: "Fork", d: "Each ticket is handed to three resolver agents on three different model providers. Each one works in its own copy-on-write fork of your live data, with real tools." },
  { n: "02", t: "Resolve independently", d: "Agents plan and execute inside their sandbox. They cannot see each other, so their errors stay uncorrelated. Nothing touches production." },
  { n: "03", t: "Compare effects, not words", d: "Each fork's net state change is canonicalized and fingerprinted. Agreement means byte-identical outcomes, not similar-sounding answers." },
  { n: "04", t: "Commit or escalate", d: "With a quorum on the same change, and deterministic policy invariants passing, the change is committed atomically with serializable validation. Without a quorum, a human sees exactly which fields diverge." },
];

export default function Home() {
  const { data: evals } = usePoll<EvalSummary[]>("/api/eval", 60000);
  const h = headline(evals);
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
              Quorum resolves operational tickets end to end: refunds, exchanges, cancellations, address changes.
              Every ticket runs in parallel sandboxed universes. The change is committed only when independent agents
              converge on the same state change. When they don&apos;t, that disagreement is precisely where a human is needed.
            </p>
            <div className="mt-8 flex gap-3">
              <Link href="/console/" className="btn-shine rounded-lg font-medium px-5 py-2.5">Open the console</Link>
              <Link href="/architecture/" className="rounded-lg border border-line-2 bg-panel/50 px-5 py-2.5 transition-colors hover:border-agent">How it works</Link>
            </div>
          </motion.div>
          <motion.div className="hidden lg:block" initial={{ opacity: 0, scale: 0.92 }} animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.8, delay: 0.15, ease: [0.2, 0.8, 0.2, 1] }}>
            <ForkScene />
          </motion.div>
        </div>
      </section>

      <section className="grid md:grid-cols-3 gap-4">
        <Tilt className="rounded-[14px]"><div className="panel lift h-full p-5">
          <div className="text-3xl font-semibold">92.5%</div>
          <p className="text-sm text-muted mt-2">of in-production agents studied deliver their output to a human rather than acting on it. Teams deliberately limit autonomy, and reliability is their top challenge.</p>
          <a className="text-xs text-faint hover:text-agent" href="https://www.emergentmind.com/papers/2512.04123" target="_blank">Measuring AI Agents in Production (2025)</a>
        </div></Tilt>
        <Tilt className="rounded-[14px]"><div className="panel lift h-full p-5">
          <div className="text-3xl font-semibold">61% → 25%</div>
          <p className="text-sm text-muted mt-2">Approximate gpt-4o retail success: on a single try (pass^1) vs. succeeding on all 8 repeated tries of the same task (pass^8). The same agent, on the same task, often acts differently.</p>
          <a className="text-xs text-faint hover:text-agent" href="https://arxiv.org/abs/2406.12045" target="_blank">τ-bench, ICLR 2025</a>
        </div></Tilt>
        <Tilt className="rounded-[14px]"><div className="panel lift h-full p-5">
          <div className="text-3xl font-semibold">up to 32%</div>
          <p className="text-sm text-muted mt-2">error rate when debating agents commit whatever they reach consensus on, in one 2026 study. Agreement must be on effects, and backed by checks that fail independently.</p>
          <a className="text-xs text-faint hover:text-agent" href="https://arxiv.org/html/2604.07667v2" target="_blank">Conformal Social Choice (2026)</a>
        </div></Tilt>
      </section>

      <section className="mt-16">
        <h2 className="text-2xl font-semibold tracking-tight">Inconsistency becomes a routing signal, not a defect</h2>
        <div className="mt-6 grid md:grid-cols-4 gap-4">
          {STEPS.map((s, i) => (
            <motion.div key={s.n} className="panel lift p-5" initial={{ opacity: 0, y: 18 }} whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: "-60px" }} transition={{ duration: 0.5, delay: i * 0.08 }}>
              <div className="mono text-xs text-agent">{s.n}</div>
              <div className="mt-2 font-medium">{s.t}</div>
              <p className="mt-2 text-sm text-muted leading-relaxed">{s.d}</p>
            </motion.div>
          ))}
        </div>
      </section>

      <section className="mt-16 panel p-6">
        <div className="flex items-center gap-3">
          <h2 className="text-xl font-semibold">Measured on τ²-bench retail</h2>
          <Link href="/evaluation/" className="ml-auto text-sm text-agent hover:underline">Full results →</Link>
        </div>
        {h ? (
          <div className="mt-4 grid md:grid-cols-3 gap-4 text-sm">
            <div><div className="text-2xl font-semibold text-commit">{h.quorumPrecision}</div><div className="text-muted">precision of autonomous decisions (Quorum, majority)</div></div>
            <div><div className="text-2xl font-semibold text-danger">{h.singleHarmful} → {h.quorumHarmful}</div><div className="text-muted">wrong state changes committed: best single agent → Quorum</div></div>
            <div><div className="text-2xl font-semibold">{h.coverage}</div><div className="text-muted">of tickets fully autonomous; the rest go to a human with a precise divergence report</div></div>
            <div className="md:col-span-3 text-xs text-faint">{h.note}</div>
          </div>
        ) : (
          <p className="mt-3 text-sm text-muted">The benchmark has not been run on this deployment yet. The harness, method and ground truth are in the repository (<span className="mono">backend/eval</span>). We publish only numbers we actually measured.</p>
        )}
      </section>
      <footer className="mt-16 pb-6 text-xs text-faint">
        Built for the Zyrelyx Global AI Hackathon · Retail data and tasks from τ²-bench (Sierra Research, MIT) · runs entirely on free model tiers
      </footer>
    </Shell>
  );
}
