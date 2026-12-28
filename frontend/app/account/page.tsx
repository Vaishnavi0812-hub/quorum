"use client";

import clsx from "clsx";
import { motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { HOME, Shell } from "@/components/Shell";
import { Account, api, rememberedEmail, Role, saveSession, useAccount } from "@/lib/api";

const DEMO_TRAVELLERS: [string, string][] = [
  ["Isabella Muller", "isabella.muller7926@example.com"], ["Sophia Taylor", "sophia.taylor4639@example.com"],
  ["Aarav Garcia", "aarav.garcia6639@example.com"], ["Omar Davis", "omar.davis7857@example.com"],
  ["Amelia Sanchez", "amelia.sanchez3631@example.com"], ["Aarav Ahmed", "aarav.ahmed6812@example.com"],
  ["Anya Garcia", "anya.garcia8816@example.com"], ["Sophia Silva", "sophia.silva5929@example.com"],
  ["Omar Rossi", "omar.rossi5980@example.com"], ["Ethan Martin", "ethan.martin2913@example.com"],
];
const DEMO_PASSWORD = "Travel2026";

const COPY: Record<Role, { title: string; login: string; signup: string; blurb: string }> = {
  customer: {
    title: "Travellers", login: "Log in to manage your trips", signup: "Create your traveller account",
    blurb: "See your bookings, cancel or change flights, add bags and get help with delays.",
  },
  staff: {
    title: "Airline staff", login: "Staff log in", signup: "Create a staff account",
    blurb: "Review requests the assistants couldn't settle, approve large refunds and look up any booking.",
  },
};

const inputCls = "w-full bg-panel-2 border border-line rounded-lg px-3.5 py-2.5 outline-none focus:border-agent text-[15px]";

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <div className="text-sm mb-1.5">{label}</div>
      {children}
      {hint && <div className="text-xs text-muted mt-1">{hint}</div>}
    </label>
  );
}

export default function AccountPage() {
  const router = useRouter();
  const { account, ready } = useAccount();
  const [role, setRole] = useState<Role>("customer");
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [next, setNext] = useState<string | null>(null);
  const [f, setF] = useState({ name: "", email: "", password: "", code: "" });
  const [remember, setRemember] = useState(true);
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const r = (q.get("role") === "staff" ? "staff" : "customer") as Role;
    setRole(r);
    setMode(q.get("mode") === "signup" ? "signup" : "login");
    setNext(q.get("next"));
    const remembered = rememberedEmail(r);
    setF((p) => ({ ...p, email: remembered }));
    setRemember(remembered ? true : r === "customer");
  }, []);

  const switchTo = (r: Role, m: "login" | "signup") => {
    setRole(r); setMode(m); setErr(null);
    setF({ name: "", email: rememberedEmail(r), password: "", code: "" });
    window.history.replaceState(null, "", `/account/?role=${r}${m === "signup" ? "&mode=signup" : ""}`);
  };
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((p) => ({ ...p, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const body = mode === "login"
        ? { role, email: f.email, password: f.password, remember }
        : { role, name: f.name, email: f.email, password: f.password, staff_code: f.code, remember };
      const r = await api<{ token: string; expires: number; account: Account }>(`/api/auth/${mode}`, { method: "POST", body: JSON.stringify(body) });
      saveSession(r, remember);
      const mine = role === "staff" ? ["/console", "/state"] : ["/trips"];
      const dest = next && mine.some((p) => next.startsWith(p)) ? next : HOME[role];
      router.replace(dest);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  const c = COPY[role];
  return (
    <Shell>
      <div className="max-w-5xl mx-auto grid lg:grid-cols-[1fr_440px] gap-10 items-start pt-4">
        <div className="pt-4">
          <div className="inline-flex rounded-xl border border-line p-1 bg-panel/60">
            {(["customer", "staff"] as Role[]).map((r) => (
              <button key={r} onClick={() => switchTo(r, mode)}
                className={clsx("relative isolate rounded-lg px-4 py-2 text-sm", role === r ? "text-text" : "text-muted hover:text-text")}>
                {role === r && <motion.span layoutId="role-pill" className="absolute inset-0 -z-10 rounded-lg bg-panel-2 border border-line-2" />}
                {COPY[r].title}
              </button>
            ))}
          </div>
          <h1 className="mt-6 text-4xl font-semibold tracking-tight">{mode === "login" ? c.login : c.signup}</h1>
          <p className="mt-3 text-lg text-muted max-w-md">{c.blurb}</p>
          {ready && account && (
            <div className="mt-6 panel p-4 text-sm">
              You&apos;re logged in as <span className="font-medium">{account.name}</span>.{" "}
              <Link href={HOME[account.role]} className="text-agent hover:underline">
                Go to {account.role === "staff" ? "the staff dashboard" : "my trips"} →
              </Link>
            </div>
          )}
          {role === "customer" && mode === "login" && (
            <div className="mt-8">
              <div className="text-sm text-muted">Demo travellers (password <span className="text-text font-medium">{DEMO_PASSWORD}</span>). Tap one to fill in the form.</div>
              <div className="mt-3 grid sm:grid-cols-2 gap-2 max-w-lg">
                {DEMO_TRAVELLERS.map(([name, email]) => (
                  <button key={email} type="button" onClick={() => { setF((p) => ({ ...p, email, password: DEMO_PASSWORD })); setErr(null); }}
                    className={clsx("panel text-left px-3 py-2 hover:border-agent/60", f.email === email && "border-agent/70")}>
                    <div className="text-sm font-medium">{name}</div>
                    <div className="text-[11px] text-muted truncate">{email}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
          {role === "staff" && (
            <p className="mt-8 text-sm text-muted max-w-md">
              Staff accounts can only be created with the airline&apos;s staff code. Ask your manager for it.
            </p>
          )}
        </div>

        <form onSubmit={submit} className="panel p-6 space-y-4">
          {mode === "signup" && (
            <Field label="Full name"><input className={inputCls} value={f.name} onChange={set("name")} autoComplete="name" required={role === "staff"} /></Field>
          )}
          <Field label="Email" hint={mode === "signup" && role === "customer" ? "Use the email you booked with, so we can find your trips." : undefined}>
            <input className={inputCls} type="email" value={f.email} onChange={set("email")} autoComplete="email" required />
          </Field>
          <Field label="Password" hint={mode === "signup" ? "At least 8 characters, with letters and a number." : undefined}>
            <div className="relative">
              <input className={inputCls + " pr-16"} type={showPw ? "text" : "password"} value={f.password} onChange={set("password")}
                autoComplete={mode === "login" ? "current-password" : "new-password"} required />
              <button type="button" onClick={() => setShowPw(!showPw)} className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted hover:text-text">
                {showPw ? "Hide" : "Show"}
              </button>
            </div>
          </Field>
          {mode === "signup" && role === "staff" && (
            <Field label="Staff code" hint="Given to airline employees only. Without it, a staff account can't be created.">
              <input className={inputCls + " uppercase tracking-widest"} value={f.code} onChange={set("code")} required autoComplete="off" placeholder="Staff code from your manager" />
            </Field>
          )}
          <label className="flex items-center gap-2 text-sm select-none cursor-pointer">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="h-4 w-4 accent-[var(--agent)]" />
            Remember me on this device
          </label>
          {err && <div className="rounded-lg border border-danger/50 bg-danger/10 px-3 py-2 text-sm text-danger">{err}</div>}
          <button type="submit" disabled={busy} className="btn-shine w-full rounded-lg py-3 font-medium disabled:opacity-60">
            {busy ? "Please wait…" : mode === "login" ? "Log in" : "Create account"}
          </button>
          <div className="text-sm text-muted text-center">
            {mode === "login" ? (
              <>New here? <button type="button" onClick={() => switchTo(role, "signup")} className="text-agent hover:underline">Create an account</button></>
            ) : (
              <>Already have an account? <button type="button" onClick={() => switchTo(role, "login")} className="text-agent hover:underline">Log in</button></>
            )}
          </div>
        </form>
      </div>
    </Shell>
  );
}
