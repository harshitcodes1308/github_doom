"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type Me = {
  loggedIn: boolean;
  user: { login: string; name: string | null; avatar: string | null } | null;
  oauthConfigured: boolean;
};

export function Nav() {
  const [me, setMe] = useState<Me | null>(null);
  const [unread, setUnread] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Array<{ fullName: string; description: string | null; stars: number; language: string | null }>>([]);

  useEffect(() => {
    api<Me>("/api/me").then(setMe).catch(() => {});
  }, []);

  useEffect(() => {
    if (!me?.loggedIn) return;
    api<{ unread: number }>("/api/notifications")
      .then((r) => setUnread(r.unread))
      .catch(() => {});
  }, [me?.loggedIn]);

  useEffect(() => {
    const t = setTimeout(() => {
      if (!q.trim()) {
        setResults([]);
        return;
      }
      api<{ results: typeof results }>(`/api/search?q=${encodeURIComponent(q)}`)
        .then((r) => setResults(r.results.slice(0, 8)))
        .catch(() => {});
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <header className="fixed inset-x-0 top-0 z-40 border-b border-line bg-bg/80 backdrop-blur">
      <div className="mx-auto flex h-12 max-w-5xl items-center gap-3 px-4">
        <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
          <span aria-hidden>🌀</span>
          <span className="hidden sm:inline">GitHub Doom</span>
        </Link>

        <nav className="ml-2 flex items-center gap-1 text-sm text-muted">
          <Link href="/explore" className="rounded-md px-2 py-1 hover:bg-surface hover:text-ink">Explore</Link>
          {me?.loggedIn && (
            <Link href="/saves" className="rounded-md px-2 py-1 hover:bg-surface hover:text-ink">Saves</Link>
          )}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <button
            aria-label="Search repositories"
            className="rounded-md border border-line bg-surface px-2.5 py-1 text-sm text-muted hover:text-ink"
            onClick={() => setSearchOpen((v) => !v)}
          >
            🔍
          </button>
          {me?.loggedIn && (
            <Link
              href="/notifications"
              aria-label={`Notifications${unread ? ` (${unread} unread)` : ""}`}
              className="relative rounded-md border border-line bg-surface px-2.5 py-1 text-sm hover:text-ink"
            >
              🔔
              {unread > 0 && (
                <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-danger px-1 text-center text-[10px] font-bold text-white">
                  {unread > 9 ? "9+" : unread}
                </span>
              )}
            </Link>
          )}
          {me?.loggedIn ? (
            <Link
              href={`/u/${me.user!.login}`}
              className="flex items-center gap-2 rounded-md border border-line bg-surface px-2 py-1 text-sm"
            >
              {me.user!.avatar ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={me.user!.avatar} alt="" className="h-5 w-5 rounded-full" />
              ) : (
                <span aria-hidden>👤</span>
              )}
              <span className="hidden sm:inline">{me.user!.login}</span>
            </Link>
          ) : me?.oauthConfigured ? (
            <a
              href="/api/auth/login"
              className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90"
            >
              Sign in with GitHub
            </a>
          ) : null}
        </div>
      </div>

      {searchOpen && (
        <div className="border-t border-line bg-surface px-4 py-2">
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search repos, topics, languages…"
            className="w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent"
          />
          {results.length > 0 && (
            <ul className="mt-2 max-h-72 overflow-y-auto">
              {results.map((r) => (
                <li key={r.fullName}>
                  <a
                    href={`https://github.com/${r.fullName}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block rounded-md px-2 py-1.5 text-sm hover:bg-surface-2"
                  >
                    <span className="font-medium">{r.fullName}</span>
                    <span className="ml-2 text-muted">★ {r.stars}{r.language ? ` · ${r.language}` : ""}</span>
                    {r.description && <div className="truncate text-xs text-muted">{r.description}</div>}
                  </a>
                </li>
              ))}
            </ul>
          )}
          {q && results.length === 0 && <p className="py-2 text-sm text-muted">No matches in the indexed corpus yet.</p>}
        </div>
      )}
    </header>
  );
}
