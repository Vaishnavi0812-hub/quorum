"use client";

import clsx from "clsx";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { api, Config, usePoll } from "@/lib/api";

const NAV = [
  { href: "/console/", label: "Console" },
  { href: "/state/", label: "State" },
  { href: "/evaluation/", label: "Evaluation" },
  { href: "/architecture/", label: "Architecture" },
];

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M3 12h4M7 12c3-6 6-6 9-6M7 12h9M7 12c3 6 6 6 9 6" stroke="var(--agent)" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="18.5" cy="12" r="2.6" fill="var(--commit)" />
      <circle cx="3" cy="12" r="1.6" fill="var(--text)" />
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
        <button className="w-full rounded-lg bg-agent text-bg font-medium py-2 hover:brightness-110">Sign in</button>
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
  const { data: config } = usePoll<Config>("/api/config", 15000);
  const operator = useOperator();
  const [signIn, setSignIn] = useState(false);
  return (
    <div className="min-h-screen flex flex-col">
      <header className="sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur">
        <div className={clsx("mx-auto flex items-center gap-6 px-5 h-14", wide ? "max-w-[1600px]" : "max-w-6xl")}>
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <Logo /> Quorum
          </Link>
          <nav className="flex items-center gap-1 text-sm">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href}
                className={clsx("px-3 py-1.5 rounded-md transition-colors",
                  path?.startsWith(n.href.replace(/\/$/, "")) ? "bg-panel-2 text-text" : "text-muted hover:text-text")}>
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-5">
            <ProviderStrip config={config} />
            {operator ? (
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
      <main className={clsx("mx-auto w-full flex-1 px-5 py-6", wide ? "max-w-[1600px]" : "max-w-6xl")}>{children}</main>
      {signIn && <SignIn onClose={() => setSignIn(false)} />}
    </div>
  );
}
