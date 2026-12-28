"use client";

import clsx from "clsx";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { api, Config, usePoll } from "@/lib/api";
import { Sky } from "./Sky";

const NAV = [
  { href: "/trips/", label: "My trips", staff: false },
  { href: "/console/", label: "Requests", staff: true },
  { href: "/state/", label: "Lookup", staff: true },
];
const isStaffPath = (p: string | null) => !!p && (p.startsWith("/console") || p.startsWith("/state"));

/** Three flight paths converging into one plane: independent agents, one agreed outcome. */
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M1.5 5C6 5 8 12 12 12M1.5 19C6 19 8 12 12 12M1.5 12H12" stroke="var(--info)" strokeWidth="1.4"
        strokeLinecap="round" strokeDasharray="2 2.2" />
      <path d="M12 11.2h8.6c1.3 0 2.4.4 2.4.8s-1.1.8-2.4.8H12zM16.6 11.2l-2.8-5h1.4l4.1 5zM16.6 12.8l-2.8 5h1.4l4.1-5zM12.6 11.2l-1.2-2.4h1l1.9 2.4zM12.6 12.8l-1.2 2.4h1l1.9-2.4z"
        fill="var(--agent)" />
    </svg>
  );
}

export function useOperator() {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    const t = localStorage.getItem("quorum.operator");
    setName(t ? t.split(".")[0] : null);
    const on = () => {
      const t2 = localStorage.getItem("quorum.operator");
      setName(t2 ? t2.split(".")[0] : null);
    };
    window.addEventListener("quorum-auth", on);
    return () => window.removeEventListener("quorum-auth", on);
  }, []);
  return name;
}

function SignIn({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const r = await api<{ token: string }>("/api/auth/login", { method: "POST", body: JSON.stringify({ name, code }) });
      localStorage.setItem("quorum.operator", r.token);
      window.dispatchEvent(new Event("quorum-auth"));
      onClose();
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm grid place-items-center" onClick={onClose}>
      <form onSubmit={submit} onClick={(e) => e.stopPropagation()} className="panel w-[360px] p-6 space-y-4">
        <div>
          <div className="text-lg font-semibold">Operator sign-in</div>
          <p className="text-sm text-muted mt-1">Operators resolve escalations and approve high-risk changes. Every decision is audited.</p>
        </div>
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name"
          className="w-full bg-panel-2 border border-line rounded-lg px-3 py-2 outline-none focus:border-agent" />
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Access code" type="password"
          className="w-full bg-panel-2 border border-line rounded-lg px-3 py-2 outline-none focus:border-agent" />
        {err && <div className="text-sm text-danger">{err}</div>}
        <button className="btn-shine w-full rounded-lg font-medium py-2">Sign in</button>
      </form>
    </div>
  );
}

export function ProviderStrip({ config }: { config: Config | null }) {
  if (!config) return null;
  if (!config.providers.length) {
    return <span className="text-xs text-danger">No model provider configured</span>;
  }
  return (
    <div className="flex items-center gap-3">
      {config.providers.map((p) => (
        <span key={p.name} title={`${p.model} · ${p.calls} calls · ${p.last_error ?? "healthy"}`}
          className="flex items-center gap-1.5 text-xs text-muted">
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: p.available ? "var(--commit)" : "var(--review)" }} />
          {p.name}
        </span>
      ))}
    </div>
  );
}

export function Shell({ children, wide = false }: { children: React.ReactNode; wide?: boolean }) {
  const path = usePathname();
  const staff = isStaffPath(path);
  const { data: config } = usePoll<Config>(staff ? "/api/config" : null, 15000);
  const operator = useOperator();
  const [signIn, setSignIn] = useState(false);
  return (
    <div className="relative min-h-screen flex flex-col">
      <Sky />
      <header className="sticky top-0 z-40 border-b border-line bg-bg/60 backdrop-blur-md">
        <div className={clsx("mx-auto flex items-center gap-6 px-5 h-14", wide ? "max-w-[1600px]" : "max-w-6xl")}>
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <Logo /> Quorum
            {staff && <span className="ml-1 rounded border border-review/60 px-1.5 py-0.5 text-[10px] uppercase tracking-[0.14em] text-review">Staff</span>}
          </Link>
          <nav className="flex items-center gap-1 text-sm">
            {NAV.filter((n) => n.staff === staff).map((n) => {
              const active = path?.startsWith(n.href.replace(/\/$/, ""));
              return (
                <span key={n.href} className="flex items-center">
                <Link href={n.href}
                  className={clsx("relative isolate px-3 py-1.5 rounded-md transition-colors", active ? "text-text" : "text-muted hover:text-text")}>
                  {active && (
                    <motion.span layoutId="nav-pill" className="absolute inset-0 -z-10 rounded-md border border-line-2 bg-panel-2"
                      transition={{ type: "spring", stiffness: 420, damping: 34 }} />
                  )}
                  {n.label}
                </Link>
                </span>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-5">
            {staff && <ProviderStrip config={config} />}
            {!staff ? (
              <Link href="/console/" className="text-xs text-muted hover:text-text">Airline staff →</Link>
            ) : operator ? (
              <button className="text-xs text-muted hover:text-text" onClick={() => {
                localStorage.removeItem("quorum.operator"); window.dispatchEvent(new Event("quorum-auth"));
              }}>
                Operator: <span className="text-text">{operator}</span> · sign out
              </button>
            ) : (
              <button onClick={() => setSignIn(true)} className="text-xs border border-line-2 rounded-md px-2.5 py-1 hover:border-agent">
                Operator sign-in
              </button>
            )}
          </div>
        </div>
      </header>
      <motion.main key={path} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: [0.2, 0.8, 0.2, 1] }}
        className={clsx("relative z-10 mx-auto w-full flex-1 px-5 py-6", wide ? "max-w-[1600px]" : "max-w-6xl")}>{children}</motion.main>
      {signIn && <SignIn onClose={() => setSignIn(false)} />}
    </div>
  );
}
