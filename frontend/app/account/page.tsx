"use client";

import clsx from "clsx";
import { motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { HOME, Shell } from "@/components/Shell";
import { Account, api, rememberedEmail, Role, saveSession, useAccount } from "@/lib/api";

const COPY: Record<Role, { title: string; heading: string; blurb: string }> = {
  customer: {
    title: "Travellers", heading: "Manage your trips",
    blurb: "Enter the email you booked with to see your bookings, cancel or change flights, add bags and get help with delays.",
  },
  staff: {
    title: "Airline staff", heading: "Staff portal",
    blurb: "Review requests the assistants couldn't settle, approve large refunds and look up any booking.",
  },
};

const inputCls = "w-full bg-panel-2 border border-line rounded-lg px-3.5 py-2.5 outline-none focus:border-agent text-[15px]";

export default function AccountPage() {
  const router = useRouter();
  const { account, ready } = useAccount();
  const [role, setRole] = useState<Role>("customer");
  const [next, setNext] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [demo, setDemo] = useState<{ name: string; email: string }[]>([]);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setRole(q.get("role") === "staff" ? "staff" : "customer");
    setNext(q.get("next"));
    setEmail(rememberedEmail("customer"));
    api<{ name: string; email: string }[]>("/api/auth/demo").then(setDemo).catch(() => {});
  }, []);

  const switchTo = (r: Role) => {
    setRole(r); setErr(null); setPassword("");
    window.history.replaceState(null, "", `/account/?role=${r}`);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const body = role === "staff" ? { role, password, remember } : { role, email, remember };
      const r = await api<{ token: string; expires: number; account: Account }>("/api/auth/login", { method: "POST", body: JSON.stringify(body) });
      saveSession(r, remember);
      const mine = role === "staff" ? ["/console", "/state"] : ["/trips"];
      router.replace(next && mine.some((p) => next.startsWith(p)) ? next : HOME[role]);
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
              <button key={r} onClick={() => switchTo(r)}
                className={clsx("relative isolate rounded-lg px-4 py-2 text-sm", role === r ? "text-text" : "text-muted hover:text-text")}>
                {role === r && <motion.span layoutId="role-pill" className="absolute inset-0 -z-10 rounded-lg bg-panel-2 border border-line-2" />}
                {COPY[r].title}
              </button>
            ))}
          </div>
          <h1 className="mt-6 text-4xl font-semibold tracking-tight">{c.heading}</h1>
          <p className="mt-3 text-lg text-muted max-w-md">{c.blurb}</p>
          {ready && account && (
            <div className="mt-6 panel p-4 text-sm">
              You&apos;re signed in as <span className="font-medium">{account.name}</span>.{" "}
              <Link href={HOME[account.role]} className="text-agent hover:underline">
                Go to {account.role === "staff" ? "the staff portal" : "my trips"} →
              </Link>
            </div>
          )}
          {role === "customer" && demo.length > 0 && (
            <div className="mt-8">
              <div className="text-sm text-muted">Demo travellers. Tap one to fill in the email.</div>
              <div className="mt-3 grid sm:grid-cols-2 gap-2 max-w-lg">
                {demo.map((d) => (
                  <button key={d.email} type="button" onClick={() => { setEmail(d.email); setErr(null); }}
                    className={clsx("panel text-left px-3 py-2 hover:border-agent/60", email === d.email && "border-agent/70")}>
                    <div className="text-sm font-medium">{d.name}</div>
                    <div className="text-[11px] text-muted truncate">{d.email}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <form onSubmit={submit} className="panel p-6 space-y-4">
          {role === "customer" ? (
            <label className="block">
              <div className="text-sm mb-1.5">Email you booked with</div>
              <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
            </label>
          ) : (
            <label className="block">
              <div className="text-sm mb-1.5">Staff password</div>
              <div className="relative">
                <input className={inputCls + " pr-16"} type={showPw ? "text" : "password"} value={password}
                  onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required autoFocus />
                <button type="button" onClick={() => setShowPw(!showPw)} className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted hover:text-text">
                  {showPw ? "Hide" : "Show"}
                </button>
              </div>
              <div className="text-xs text-muted mt-1">One password for all airline staff. Ask your manager if you don&apos;t have it.</div>
            </label>
          )}
          <label className="flex items-center gap-2 text-sm select-none cursor-pointer">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="h-4 w-4 accent-[var(--agent)]" />
            Remember me on this device
          </label>
          {err && <div className="rounded-lg border border-danger/50 bg-danger/10 px-3 py-2 text-sm text-danger">{err}</div>}
          <button type="submit" disabled={busy} className="btn-shine w-full rounded-lg py-3 font-medium disabled:opacity-60">
            {busy ? "Please wait…" : role === "staff" ? "Enter staff portal" : "See my trips"}
          </button>
        </form>
      </div>
    </Shell>
  );
}
