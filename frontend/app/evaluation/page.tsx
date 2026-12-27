"use client";

import { Shell } from "@/components/Shell";
import { usePoll } from "@/lib/api";
import { EvalSummary, pct, Rates, singles } from "@/lib/eval";

function Bar({ r }: { r: Rates }) {
  return (
    <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-panel-2">
      <div style={{ width: `${r.correct * 100}%`, background: "var(--commit)" }} />
      <div style={{ width: `${r.harmful * 100}%`, background: "var(--danger)" }} />
      <div style={{ width: `${r.deferred * 100}%`, background: "var(--line-2)" }} />
    </div>
  );
}

function Row({ name, sub, r, highlight }: { name: string; sub?: string; r: Rates; highlight?: boolean }) {
  return (
    <tr className={highlight ? "bg-commit/5" : ""}>
      <td className="px-4 py-3 text-sm">{name}{sub && <div className="text-xs text-faint mt-0.5">{sub}</div>}</td>
      <td className="px-4 py-3 w-[34%]"><Bar r={r} /></td>
      <td className="px-4 py-3 mono text-sm text-commit">{pct(r.correct)}</td>
      <td className="px-4 py-3 mono text-sm text-danger">{pct(r.harmful)}</td>
      <td className="px-4 py-3 mono text-sm text-muted">{pct(r.deferred)}</td>
      <td className="px-4 py-3 mono text-sm">{r.precision_when_autonomous !== undefined ? pct(r.precision_when_autonomous) :
        pct(r.correct + r.harmful ? r.correct / (r.correct + r.harmful) : null)}</td>
    </tr>
  );
}

export default function EvaluationPage() {
  const { data, error } = usePoll<EvalSummary[]>("/api/eval", 60000);
  return (
    <Shell>
      <h1 className="text-2xl font-semibold tracking-tight">Evaluation</h1>
      <p className="text-sm text-muted mt-1 max-w-3xl">
        τ²-bench retail and airline (Sierra Research), in ticket mode: each task&apos;s own customer text is sent as an asynchronous ticket.
        A resolution is <span className="text-commit">correct</span> if its state change is identical to the benchmark&apos;s ground truth,
        and <span className="text-danger">harmful</span> if it commits a different change.
        <span className="text-muted"> Deferred</span> tickets go to a human. Single-agent baselines and Quorum are scored on the <em>same</em> runs.
      </p>
      {error && (
        <div className="panel mt-6 p-6 text-sm text-muted">
          No evaluation results on this deployment yet. Run <span className="mono">python -m eval.run_eval --split test</span> in <span className="mono">backend/</span>.
          We do not show numbers we have not measured.
        </div>
      )}
      {data?.map((s) => (
        <div key={s.name} className="panel mt-6 overflow-hidden">
          <div className="p-4 border-b border-line flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
            <span className="font-medium">{s.name}</span>
            <span className="text-muted">{s.domain ?? "retail"} · {s.tasks} tasks · {s.split} split</span>
            <span className="text-muted">models: {Object.entries(s.models).map(([p, m]) => `${p}=${m}`).join(", ")}</span>
            <span className="text-muted">auth accuracy {pct(s.auth_accuracy)}</span>
            <span className="text-muted">{s.avg_llm_calls_per_ticket.toFixed(1)} calls · {Math.round(s.avg_tokens_per_ticket).toLocaleString()} tokens · {s.avg_latency_s.toFixed(0)}s per ticket</span>
          </div>
          <table className="w-full">
            <thead><tr className="text-left text-xs text-faint">
              <th className="px-4 py-2 font-normal">policy</th><th className="px-4 py-2 font-normal">outcomes</th>
              <th className="px-4 py-2 font-normal">correct</th><th className="px-4 py-2 font-normal">harmful</th>
              <th className="px-4 py-2 font-normal">deferred</th><th className="px-4 py-2 font-normal">precision when autonomous</th>
            </tr></thead>
            <tbody className="divide-y divide-line">
              {singles(s).map(([p, r]) => (
                <Row key={p} name={`Single agent: ${s.models[p] ?? p}`} r={r}
                  sub={`${p}${r.unavailable ? ` · unavailable (quota / network) on ${pct(r.unavailable)} of tasks, counted as deferred` : ""}`} />
              ))}
              {s["quorum:majority"] ? <Row name="Quorum: 2 of 3 agree + invariants" sub="agents that fail or escalate abstain"
                r={s["quorum:majority"] as Rates} highlight /> : null}
              {s["quorum:unanimous"] ? <Row name="Quorum: all responding agents agree (at least 2) + invariants"
                sub="any dissenting vote sends the ticket to a human" r={s["quorum:unanimous"] as Rates} highlight /> : null}
            </tbody>
          </table>
        </div>
      ))}
    </Shell>
  );
}
