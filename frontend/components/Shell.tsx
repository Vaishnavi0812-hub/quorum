"use client";

import clsx from "clsx";
import { motion } from "motion/react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { clearSession, Role, useAccount } from "@/lib/api";
import { Sky } from "./Sky";

const NAV: Record<Role, { href: string; label: string }[]> = {
  customer: [{ href: "/trips/", label: "My trips" }],
  staff: [{ href: "/console/", label: "Requests" }, { href: "/state/", label: "Lookup" }],
};
export const HOME: Record<Role, string> = { customer: "/trips/", staff: "/console/" };

/** Three flight paths converging into one plane: independent assistants, one agreed outcome. */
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

/**
 * Page frame. With `role`, the page belongs to that dashboard: anyone not signed in with that kind of
 * account is sent to its login page.
 */
export function Shell({ children, role, wide = false }: { children: React.ReactNode; role?: Role; wide?: boolean }) {
  const path = usePathname();
  const router = useRouter();
  const { account, ready } = useAccount();
  const allowed = !role || account?.role === role;

  useEffect(() => {
    if (ready && role && account?.role !== role) {
      router.replace(`/account/?role=${role}&next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
    }
  }, [ready, role, account, router]);

  const nav = account ? NAV[account.role] : [];
  return (
    <div className="relative min-h-screen flex flex-col">
      <Sky />
      <header className="sticky top-0 z-40 border-b border-line bg-bg/60 backdrop-blur-md">
        <div className={clsx("mx-auto flex items-center gap-6 px-5 h-14", wide ? "max-w-[1600px]" : "max-w-6xl")}>
          <Link href={account ? HOME[account.role] : "/"} className="flex items-center gap-2 font-semibold tracking-tight">
            <Logo /> Quorum Air
            {account?.role === "staff" && (
              <span className="ml-1 rounded border border-review/60 px-1.5 py-0.5 text-[10px] uppercase tracking-[0.14em] text-review">Staff</span>
            )}
          </Link>
          <nav className="flex items-center gap-1 text-sm">
            {nav.map((n) => {
              const active = path?.startsWith(n.href.replace(/\/$/, ""));
              return (
                <Link key={n.href} href={n.href}
                  className={clsx("relative isolate px-3 py-1.5 rounded-md transition-colors", active ? "text-text" : "text-muted hover:text-text")}>
                  {active && (
                    <motion.span layoutId="nav-pill" className="absolute inset-0 -z-10 rounded-md border border-line-2 bg-panel-2"
                      transition={{ type: "spring", stiffness: 420, damping: 34 }} />
                  )}
                  {n.label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-4 text-sm">
            {account ? (
              <>
                <span className="text-muted hidden sm:inline">{account.name}</span>
                <button onClick={() => { clearSession(); router.push("/"); }}
                  className="rounded-md border border-line-2 px-3 py-1 text-xs hover:border-agent">Log out</button>
              </>
            ) : ready && !path?.startsWith("/account") ? (
              <Link href="/account/?role=customer" className="rounded-md border border-line-2 px-3 py-1 text-xs hover:border-agent">Sign in</Link>
            ) : null}
          </div>
        </div>
      </header>
      <motion.main key={path} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: [0.2, 0.8, 0.2, 1] }}
        className={clsx("relative z-10 mx-auto w-full flex-1 px-5 py-6", wide ? "max-w-[1600px]" : "max-w-6xl")}>
        {allowed ? children : <div className="py-24 text-center text-muted">Taking you to the login page…</div>}
      </motion.main>
    </div>
  );
}
