"use client";

import { Shell } from "@/components/Shell";

const FLOW = [
  { t: "Ticket", s: "untrusted text · idempotency key · per-IP rate limit", c: "var(--muted)" },
  { t: "Intake agent", s: "1 LLM call · extracts identity + requests · flags manipulation", c: "var(--agent)" },
  { t: "Authenticate", s: "deterministic · email or name+zip → exactly one customer", c: "var(--info)" },
  { t: "3 resolver agents", s: "different providers · own copy-on-write fork · plan → execute → repair", c: "var(--agent)" },
  { t: "Arbiter", s: "deterministic · fingerprint clusters · quorum rule · invariants · risk tier", c: "var(--info)" },
  { t: "Commit / human", s: "serializable OCC commit · or field-level divergence → operator", c: "var(--commit)" },
];

const SECTIONS: { h: string; items: [string, string][] }[] = [
  { h: "Why multiple agents, and why on different providers", items: [
    ["Independence is the point", "Agreement is evidence only if errors are uncorrelated. Each resolver runs on a different vendor's model, in an isolated fork, with no shared scratchpad. They never see each other's work."],
    ["Agreement on effects", "Resolvers are compared on the canonical diff of the state they would commit, not on their prose. Two plans that reach the same end state agree, even if they took different routes."],
    ["Correlated-error backstop", "Deterministic invariants run on the winning diff: customer scope, immutable fields, legal status transitions, money conservation, refund destination. A wrong change that every agent agrees on is still blocked."],
  ]},
  { h: "State & memory", items: [
    ["Copy-on-write forks", "Forks read lazily from the committed store and record the version of every entity read (read set). Writes stay private (write set)."],
    ["Serializable commits", "The commit re-checks every read and written version inside one transaction. If anything changed, the commit aborts (StaleStateError) and the ticket is re-resolved against fresh state."],
    ["Precedent memory", "Operator decisions are stored per workspace and recalled with BM25 for similar tickets, as advisory context, so the cases that needed a human converge more often over time."],
    ["Event-sourced trace", "Every step is a persisted event streamed over SSE: model turns, lookups, tool executions, rollbacks, votes, commits."],
  ]},
  { h: "Reliability", items: [
    ["Crash safety by construction", "Nothing is committed before the arbiter, so an interrupted ticket is simply re-run on startup. Commits are exactly-once (the ticket id is the idempotency key)."],
    ["All-or-nothing plans", "A plan executes in a fresh fork. Any tool rejection rolls back the whole plan and is fed back to the agent for a revision, within a bounded turn budget."],
    ["Provider resilience", "Per-provider pacing, exponential backoff with jitter, daily-quota detection with parking, and automatic failover of a resolver to another provider."],
    ["Deterministic operator path", "Operators approve a fingerprint. The stored plan is re-executed on the current state and committed only if it reproduces exactly that fingerprint."],
  ]},
  { h: "Security & guardrails", items: [
    ["Scoped tools", "Every tool is bound to the deterministically authenticated customer. Cross-customer reads and writes raise a scope error, whatever the model was told."],
    ["Untrusted input", "Tickets are delimited as data. Injection heuristics plus the intake agent flag manipulation, and a flagged ticket cannot auto-commit even with consensus."],
    ["Risk tiers", "Consensus on a change that moves more money than the auto-commit limit still requires human approval (damage confinement)."],
    ["Least privilege", "Read tools only in lookups, write tools only in plans, typed argument validation, unknown tools rejected before execution. Operator actions are signed and audited."],
  ]},
];

export default function ArchitecturePage() {
  return (
    <Shell>
      <h1 className="text-2xl font-semibold tracking-tight">Architecture</h1>
      <p className="text-sm text-muted mt-1 max-w-3xl">Models are used only where judgment is needed. Everything that decides whether something happens to your data is deterministic code.</p>
      <div className="mt-6 grid md:grid-cols-6 gap-2">
        {FLOW.map((f, i) => (
          <div key={f.t} className="relative panel lift p-3">
            <div className="text-[10px] mono" style={{ color: f.c }}>{String(i + 1).padStart(2, "0")}</div>
            <div className="font-medium text-sm mt-1">{f.t}</div>
            <div className="text-xs text-muted mt-1 leading-relaxed">{f.s}</div>
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-4 text-[11px] text-faint">
        <span><span style={{ color: "var(--agent)" }}>■</span> language model</span>
        <span><span style={{ color: "var(--info)" }}>■</span> deterministic code</span>
      </div>
      {SECTIONS.map((sec) => (
        <section key={sec.h} className="mt-10">
          <h2 className="text-lg font-semibold">{sec.h}</h2>
          <div className="mt-3 grid md:grid-cols-2 gap-3">
            {sec.items.map(([t, d]) => (
              <div key={t} className="panel lift p-4"><div className="font-medium text-sm">{t}</div><p className="text-sm text-muted mt-1 leading-relaxed">{d}</p></div>
            ))}
          </div>
        </section>
      ))}
      <section className="mt-10 panel p-5 text-sm text-muted">
        <div className="font-medium text-text">Stack</div>
        Python · FastAPI · SQLAlchemy (SQLite locally, Postgres in production) · async OpenAI-compatible client for free tiers
        (Mistral, Google Gemini, Groq, OpenRouter) · Next.js static export · Tailwind · Motion. Source, tests and the benchmark harness are in the repository.
      </section>
    </Shell>
  );
}
