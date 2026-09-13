"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { api } from "@/lib/api";
import { formatStars, languageColor, repoAge, timeAgo } from "@/lib/format";
import { observeCard, track } from "@/lib/tracker";

export type FeedRepo = {
  id: number;
  fullName: string;
  ownerLogin: string;
  ownerAvatar: string | null;
  name: string;
  description: string | null;
  language: string | null;
  topics: string[];
  categories: string[];
  stars: number;
  forks: number;
  velocity24h: number;
  velocity7d: number;
  qualityScore: number;
  githubCreatedAt: string | null;
  githubPushedAt: string | null;
  htmlUrl: string;
  commentCount?: number;
};

export type FeedItemData = {
  repo: FeedRepo;
  position: number;
  source: string;
  reason: string;
  score: number;
  exploration: boolean;
  features: Record<string, number>;
};

type Props = {
  item: FeedItemData;
  feedType: string;
  requestId?: string;
  loggedIn: boolean;
  active: boolean;
  onOpenReadme: (repo: FeedRepo) => void;
  onOpenComments: (repo: FeedRepo) => void;
};

const SOURCE_BADGE: Record<string, { icon: string; label: string }> = {
  trending: { icon: "🔥", label: "Popular now" },
  rising: { icon: "🚀", label: "Rising fast" },
  fresh: { icon: "🌱", label: "Fresh" },
  community: { icon: "👤", label: "Builder push" },
  collaborative: { icon: "🧠", label: "Like your taste" },
  social: { icon: "👥", label: "From follows" },
  taste: { icon: "🎯", label: "For you" },
  topic: { icon: "🏷️", label: "Your topics" },
  continuation: { icon: "🧵", label: "Rabbit hole" },
  serendipity: { icon: "🎲", label: "Wildcard" },
};

export function RepoCard({ item, feedType, requestId, loggedIn, active, onOpenReadme, onOpenComments }: Props) {
  const { repo } = item;
  const [starred, setStarred] = useState<boolean | null>(null);
  const [saved, setSaved] = useState(false);
  const [burst, setBurst] = useState(false);
  const [starPending, setStarPending] = useState(false);
  const [showWhy, setShowWhy] = useState(false);
  const cardRef = useRef<HTMLElement>(null);
  const lastTap = useRef(0);

  const obsData = {
    repoFullName: repo.fullName,
    feedType,
    position: item.position,
    requestId,
    candidateSource: item.source,
  };

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    return observeCard(el, obsData);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (active) {
      track("dwell", obsData); // active-card heartbeat is recorded via dwell on exit; see observer
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const velocityBadge =
    repo.velocity24h > 0
      ? { label: `+${Math.round(repo.velocity24h)}/day`, cls: "bg-success/15 text-success" }
      : null;

  async function doStar() {
    if (!loggedIn) {
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- /api/auth/login is an API route that 302s to GitHub; needs a full navigation
      window.location.assign("/api/auth/login");
      return;
    }
    if (starPending) return; // double-click guard
    setStarPending(true);
    const prev = starred;
    const next = !prev;
    setStarred(next); // optimistic
    if (next) { setBurst(true); setTimeout(() => setBurst(false), 500); }
    track(next ? "star" : "unstar", obsData);
    try {
      await api(`/api/star?repo=${encodeURIComponent(repo.fullName)}`, { method: next ? "PUT" : "DELETE" });
    } catch {
      setStarred(prev); // rollback on GitHub failure
    } finally {
      setStarPending(false);
    }
  }

  async function doSave() {
    if (!loggedIn) { // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- /api/auth/login is an API route that 302s to GitHub; needs a full navigation
      window.location.assign("/api/auth/login"); return; }
    const next = !saved;
    setSaved(next);
    track(next ? "save" : "unsave", obsData);
    try {
      await api("/api/save", { method: "POST", body: JSON.stringify({ repo: repo.fullName, saved: next }) });
    } catch {
      setSaved(!next);
    }
  }

  function onCardPointerUp(e: React.PointerEvent) {
    const now = Date.now();
    if (now - lastTap.current < 320) {
      if (!starred) void doStar();
      lastTap.current = 0;
    } else {
      lastTap.current = now;
    }
  }

  const badge = SOURCE_BADGE[item.source] ?? { icon: "✨", label: "Discovery" };

  return (
    <article
      ref={cardRef}
      className="feed-item relative mx-auto flex w-full max-w-xl flex-col justify-center px-4 pt-16 pb-24 sm:px-6"
      onPointerUp={onCardPointerUp}
      aria-label={`Repository ${repo.fullName}`}
    >
      {/* source + why chip */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-surface-2 px-2.5 py-1 text-xs text-muted">
          {badge.icon} {item.exploration ? "Exploring for you" : badge.label}
        </span>
        <button
          className="rounded-full border border-line px-2.5 py-1 text-xs text-muted hover:text-ink"
          onClick={(e) => { e.stopPropagation(); setShowWhy((v) => !v); }}
          aria-expanded={showWhy}
        >
          Why this?
        </button>
        {velocityBadge && (
          <span className={`rounded-full px-2 py-1 text-xs font-medium ${velocityBadge.cls}`}>
            ↗ {velocityBadge.label}
          </span>
        )}
      </div>
      {showWhy && (
        <div className="animate-rise-in mb-3 rounded-lg border border-line bg-surface p-3 text-xs text-muted">
          <p className="mb-1 font-medium text-ink">{item.reason}</p>
          <p className="font-mono">
            score {item.score.toFixed(3)} · {Object.entries(item.features)
              .filter(([, v]) => v > 0.05)
              .sort((a, b) => b[1] - a[1])
              .slice(0, 6)
              .map(([k, v]) => `${k} ${v.toFixed(2)}`)
              .join(" · ")}
          </p>
        </div>
      )}

      {/* hero: owner avatar + name + description */}
      <div className="rounded-2xl border border-line bg-surface p-5 shadow-lg shadow-black/30">
        <div className="flex items-center gap-3">
          {repo.ownerAvatar ? (
            <Image src={repo.ownerAvatar} alt="" width={44} height={44} className="h-11 w-11 rounded-full border border-line" />
          ) : (
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-surface-2 text-lg">📦</div>
          )}
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold leading-tight">
              <a href={repo.htmlUrl} target="_blank" rel="noopener noreferrer" onClick={() => track("openGithub", obsData)}>
                {repo.fullName}
              </a>
            </h2>
            <p className="text-xs text-muted">
              {repoAge(repo.githubCreatedAt)}
              {repo.githubPushedAt ? ` · active ${timeAgo(repo.githubPushedAt)} ago` : ""}
            </p>
          </div>
        </div>

        {repo.description && <p className="mt-3 line-clamp-3 text-sm leading-relaxed text-ink/90">{repo.description}</p>}

        {/* stats row */}
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted">
          <span className="font-medium text-ink">
            <span style={{ color: languageColor(repo.language) }}>●</span> {repo.language ?? "Code"}
          </span>
          <span title={`${repo.stars} stars`}>★ {formatStars(repo.stars)}</span>
          <span title={`${repo.forks} forks`}>⑂ {formatStars(repo.forks)}</span>
          <button className="hover:text-ink" onClick={(e) => { e.stopPropagation(); onOpenComments(repo); }}>
            💬 {repo.commentCount ?? 0}
          </button>
          {repo.topics.slice(0, 3).map((t) => (
            <span key={t} className="rounded-full bg-accent/10 px-2 py-0.5 text-xs text-accent">{t}</span>
          ))}
        </div>
      </div>

      {/* action rail (right side, thumb-friendly on mobile) */}
      <div className="absolute bottom-28 right-4 flex flex-col items-center gap-4 sm:right-8">
        <RailButton
          label={starred ? "Starred" : "Star"}
          onClick={() => void doStar()}
          active={!!starred}
          activeClass="text-star"
        >
          <span className={burst ? "animate-star-burst inline-block" : "inline-block"}>
            {starred ? "⭐" : "☆"}
          </span>
        </RailButton>
        <RailButton label={saved ? "Saved" : "Save"} onClick={() => void doSave()} active={saved} activeClass="text-accent">
          {saved ? "🔖" : "📑"}
        </RailButton>
        <RailButton label="README" onClick={() => onOpenReadme(repo)}>
          📖
        </RailButton>
        <RailButton label="Comments" onClick={() => onOpenComments(repo)}>
          💬
        </RailButton>
        <RailButton
          label="Open GitHub"
          onClick={() => { track("openGithub", obsData); window.open(repo.htmlUrl, "_blank", "noopener"); }}
        >
          ↗
        </RailButton>
        {loggedIn && (
          <RailButton
            label="Not interested"
            onClick={() => {
              track("not_interested", obsData);
              api("/api/not-interested", { method: "POST", body: JSON.stringify({ repo: repo.fullName }) }).catch(() => {});
            }}
          >
            🚫
          </RailButton>
        )}
      </div>

      <p className="mt-3 text-center text-[11px] text-muted/70">
        double-tap to star · ↑↓ navigate · S star · B save · R readme · C comments
      </p>
    </article>
  );
}

function RailButton({
  label,
  onClick,
  children,
  active,
  activeClass,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  active?: boolean;
  activeClass?: string;
}) {
  return (
    <button
      aria-label={label}
      title={label}
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={`flex h-11 w-11 items-center justify-center rounded-full border border-line bg-surface/90 text-lg shadow-md backdrop-blur transition hover:scale-105 ${active ? activeClass : "text-ink"}`}
    >
      {children}
    </button>
  );
}
