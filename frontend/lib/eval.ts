export type Rates = { correct: number; harmful: number; deferred: number; n: number; precision_when_autonomous?: number | null; unavailable?: number };
export type EvalSummary = {
  name: string; domain?: string; split: string; providers: string[]; models: Record<string, string>; tasks: number;
  auth_accuracy: number; avg_llm_calls_per_ticket: number; avg_tokens_per_ticket: number; avg_latency_s: number;
  generated_at: number;
  [key: string]: unknown;
};

export const pct = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(0)}%`);

export function singles(s: EvalSummary): [string, Rates][] {
  return Object.entries(s).filter(([k]) => k.startsWith("single:")).map(([k, v]) => [k.slice(7), v as Rates]);
}
