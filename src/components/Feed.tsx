"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { track } from "@/lib/tracker";
import { RepoCard, type FeedItemData, type FeedRepo } from "./RepoCard";
import { CommentsSheet, ReadmeSheet } from "./Sheet";

type FeedResponse = {
  requestId: string;
  items: FeedItemData[];
  nextCursor: number | null;
  modelVersion: string;
  sessionWeight: number;
  fallback: boolean;
};

const TABS = [
  { id: "foryou", label: "For You" },
  { id: "rising", label: "Rising" },
  { id: "fresh", label: "Fresh" },
  { id: "following", label: "Following" },
] as const;

export function Feed({ initialTab = "foryou", loggedIn }: { initialTab?: string; loggedIn: boolean }) {
  const [tab, setTab] = useState<string>(TABS.some((t) => t.id === initialTab) ? initialTab : "foryou");
  const [items, setItems] = useState<FeedItemData[]>([]);
  const [requestId, setRequestId] = useState<string | undefined>();
  const [cursor, setCursor] = useState<number | null>(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadedTab, setLoadedTab] = useState<string | null>(null);
  const [cursorTab, setCursorTab] = useState<string | null>(null);
  const [me, setMe] = useState<{ user: { login: string } | null; oauthConfigured: boolean } | null>(null);
  const [readmeRepo, setReadmeRepo] = useState<FeedRepo | null>(null);
  const [commentsRepo, setCommentsRepo] = useState<FeedRepo | null>(null);
  const [commentCounts, setCommentCounts] = useState<Record<string, number>>({});
  // active card index drives impression quality + per-card visual state
  const [activeIdx, setActiveIdx] = useState(0);
  const visibleItems = useMemo(() => (loadedTab === tab ? items : []), [loadedTab, tab, items]);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const tabRef = useRef(tab);
  useEffect(() => {
    tabRef.current = tab;
  }, [tab]);

  const loadPage = useCallback(async (t: string, cur: number, replace: boolean) => {
    // yield first so effects calling loadPage never setState synchronously
    await Promise.resolve();
    setLoading(true);
    setError(null);
    try {
      const client = localStorage.getItem("gd_client") ?? "";
      const res = await api<FeedResponse>(`/api/feed?tab=${t}&cursor=${cur}&client=${encodeURIComponent(client)}`);
      setRequestId(res.requestId);
      setCursor(res.nextCursor);
      setCursorTab(t);
      setItems((prev) => {
        if (replace) return res.items;
        const seen = new Set(prev.map((i) => i.repo.fullName));
        return [...prev, ...res.items.filter((i) => !seen.has(i.repo.fullName))];
      });
      setLoadedTab(t);
    } catch (e) {
      if ((e as Error).message === "not_connected") setError("login");
      else setError("feed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    api<{ user: { login: string } | null; oauthConfigured: boolean }>("/api/me").then(setMe).catch(() => {});
  }, []);

  // load a fresh page whenever the tab changes (resetting the list)
  useEffect(() => {
    const id = setTimeout(() => void loadPage(tab, 0, true), 0);
    return () => clearTimeout(id);
  }, [tab, loadPage]);

  // infinite scroll: fetch the next cursor page near the bottom
  const onScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el || cursor == null || loading || cursorTab !== tabRef.current) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < el.clientHeight * 1.5;
    if (nearBottom) void loadPage(tabRef.current, cursor, false);
  }, [cursor, cursorTab, loading, loadPage]);

  // keyboard navigation (desktop power features)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable) return;
      const el = scrollerRef.current;
      if (!el) return;
      const cardH = el.clientHeight;
      if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); el.scrollBy({ top: cardH, behavior: "smooth" }); }
      else if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); el.scrollBy({ top: -cardH, behavior: "smooth" }); }
      else if (e.key === "?") alert("↑/↓ or j/k: navigate · S: star · B: save · R: README · C: comments · G: GitHub");
      else {
        const idx = Math.round(el.scrollTop / cardH);
        const item = visibleItems[idx];
        if (!item) return;
        const repo = item.repo;
        if (e.key === "r") setReadmeRepo(repo);
        else if (e.key === "c") setCommentsRepo(repo);
        else if (e.key === "g") { track("openGithub", { repoFullName: repo.fullName, requestId, position: item.position }); window.open(repo.htmlUrl, "_blank", "noopener"); }
        else if (e.key === "s" && me?.user) { void api(`/api/star?repo=${encodeURIComponent(repo.fullName)}`, { method: "PUT" }).then(() => location.reload()).catch(() => {}); }
        else if (e.key === "b" && me?.user) { void api("/api/save", { method: "POST", body: JSON.stringify({ repo: repo.fullName, saved: true }) }); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [visibleItems, requestId, me?.user]);

  // active card index drives impression quality + per-card visual state
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio > 0.7) {
            setActiveIdx(Number((entry.target as HTMLElement).dataset.idx ?? 0));
          }
        }
      },
      { threshold: 0.7 },
    );
    el.querySelectorAll("[data-idx]").forEach((n) => io.observe(n));
    return () => io.disconnect();
  }, [visibleItems]);

  return (
    <div className="relative h-dvh">
      {/* tabs */}
      <div className="fixed inset-x-0 top-12 z-30 flex justify-center gap-1 bg-gradient-to-b from-bg via-bg/90 to-transparent pb-2 pt-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${
              tab === t.id ? "bg-ink text-bg" : "bg-surface text-muted hover:text-ink"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error === "login" ? (
        <EmptyState
          icon="🔐"
          title="The Following feed needs your GitHub"
          body="Sign in to follow builders and see their pushes."
        />
      ) : error === "feed" ? (
        <EmptyState icon="⚠️" title="The feed hit a snag" body="The recommender had an issue. Refresh to retry." />
      ) : (
        <div ref={scrollerRef} onScroll={onScroll} className="feed-scroller">
          {visibleItems.length === 0 && loading && (
            <div className="feed-item flex items-center justify-center">
              <div className="w-full max-w-xl space-y-3 px-8" aria-label="Loading feed">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-3 animate-pulse rounded bg-surface" style={{ width: `${100 - i * 15}%` }} />
                ))}
              </div>
            </div>
          )}
          {visibleItems.length === 0 && !loading && (
            <EmptyState
              icon="🌀"
              title="Nothing here yet"
              body={tab === "following" ? "Follow a few builders and their pushes will land here." : "The corpus is warming up. Run the ingest job or wait a moment."}
            />
          )}
          {visibleItems.map((item, i) => (
            <div key={`${item.repo.fullName}-${item.position}`} data-idx={i} className="feed-item">
              <RepoCard
                item={item}
                feedType={tab}
                requestId={requestId}
                loggedIn={!!me?.user}
                active={i === activeIdx}
                onOpenReadme={setReadmeRepo}
                onOpenComments={setCommentsRepo}
              />
            </div>
          ))}
          {loading && visibleItems.length > 0 && (
            <div className="flex justify-center py-6 text-sm text-muted">loading more…</div>
          )}
          {cursor == null && visibleItems.length > 0 && (
            <div className="flex flex-col items-center gap-2 py-10 text-sm text-muted">
              <p>You reached the end of this page of the rabbit hole.</p>
              <Link href="/explore" className="text-accent hover:underline">Explore more repos →</Link>
            </div>
          )}
        </div>
      )}

      <ReadmeSheet repo={readmeRepo} onClose={() => setReadmeRepo(null)} />
      <CommentsSheet
        repo={commentsRepo}
        loggedIn={!!me?.user}
        onClose={() => setCommentsRepo(null)}
        onCountChange={(fullName, count) => setCommentCounts((m) => ({ ...m, [fullName]: count }))}
      />
    </div>
  );
}

function EmptyState({ icon, title, body }: { icon: string; title: string; body: string }) {
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-3 px-8 text-center">
      <div className="text-4xl">{icon}</div>
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="max-w-sm text-sm text-muted">{body}</p>
    </div>
  );
}
