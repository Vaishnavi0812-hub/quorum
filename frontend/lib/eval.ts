export type Rates = { correct: number; harmful: number; deferred: number; n: number; precision_when_autonomous?: number | null; unavailable?: number };
export type EvalSummary = {
  name: string; split: string; providers: string[]; models: Record<string, string>; tasks: number;
  auth_accuracy: number; avg_llm_calls_per_ticket: number; avg_tokens_per_ticket: number; avg_latency_s: number;
  generated_at: number;
  [key: string]: unknown;
};

export const pct = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(0)}%`);

export function singles(s: EvalSummary): [string, Rates][] {
  return Object.entries(s).filter(([k]) => k.startsWith("single:")).map(([k, v]) => [k.slice(7), v as Rates]);
}

/** Headline numbers, computed only from a real summary file; null when none exists. */
export function headline(evals: EvalSummary[] | null) {
  const s = evals?.filter((e) => e.split === "test").sort((a, b) => b.tasks - a.tasks)[0] ?? evals?.[0];
  if (!s || !s.tasks) return null;
  const maj = s["quorum:majority"] as Rates | undefined;
  if (!maj) return null;
  const best = singles(s).sort((a, b) => b[1].correct - a[1].correct)[0];
  return {
    quorumPrecision: pct(maj.precision_when_autonomous),
    quorumHarmful: pct(maj.harmful),
    singleHarmful: best ? pct(best[1].harmful) : "—",
    coverage: pct(maj.correct + maj.harmful),
    note: `${s.tasks} tasks, ${s.split} split, providers: ${s.providers.join(", ")}. Best single agent: ${best?.[0]}.`,
  };
}
