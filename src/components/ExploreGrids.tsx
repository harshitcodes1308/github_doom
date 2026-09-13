"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { formatStars } from "@/lib/format";
import { track } from "@/lib/tracker";

type Card = {
  fullName: string;
  ownerLogin: string;
  ownerAvatar: string | null;
  name: string;
  description: string | null;
  language: string | null;
  topics: string[];
  stars: number;
  velocity24h?: number;
  velocity7d?: number;
  htmlUrl: string;
  pushedBy?: { login: string; avatar: string | null };
};

type ExploreData = {
  rising: Card[];
  fresh: Card[];
  underrated: Card[];
  mostSaved: Card[];
  mostDiscussed: Card[];
  community: Card[];
};

const RAILS: Array<{ key: keyof ExploreData; title: string; blurb: string }> = [
  { key: "rising", title: "🔥 Rising Now", blurb: "Fastest star growth in the last day (measured by our own snapshots)" },
  { key: "underrated", title: "💎 Underrated", blurb: "Small, well-made projects outperforming their size" },
  { key: "fresh", title: "🌱 Fresh", blurb: "Promising repos born this month" },
  { key: "mostSaved", title: "🔖 Most Saved", blurb: "What the community bookmarks" },
  { key: "mostDiscussed", title: "💬 Most Discussed", blurb: "Where conversations are happening" },
  { key: "community", title: "🚀 Community Picks", blurb: "Pushed by builders on GitHub Doom" },
];

export function ExploreGrids() {
  const [data, setData] = useState<ExploreData | null>(null);
  useEffect(() => {
    api<ExploreData>("/api/explore").then(setData).catch(() => setData(null));
  }, []);

  if (!data) {
    return (
      <div className="mt-6 space-y-3" aria-label="Loading explore">
        {[1, 2].map((i) => <div key={i} className="h-24 animate-pulse rounded-xl bg-surface" />)}
      </div>
    );
  }

  return (
    <div className="mt-6 space-y-10">
      {RAILS.map((rail) => {
        const cards = data[rail.key];
        return (
          <section key={rail.key}>
            <h2 className="text-lg font-semibold">{rail.title}</h2>
            <p className="text-xs text-muted">{rail.blurb}</p>
            {cards.length === 0 ? (
              <p className="mt-3 rounded-xl border border-dashed border-line p-6 text-center text-sm text-muted">
                Nothing here yet — the ingestion job will fill this rail.
              </p>
            ) : (
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {cards.map((c) => <ExploreCard key={c.fullName} card={c} />)}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function ExploreCard({ card }: { card: Card }) {
  return (
    <a
      href={card.htmlUrl}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => track("openGithub", { repoFullName: card.fullName, metadata: { surface: "explore" } })}
      className="block rounded-xl border border-line bg-surface p-4 transition hover:border-accent/50"
    >
      <div className="flex items-center gap-2">
        {card.ownerAvatar && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={card.ownerAvatar} alt="" className="h-6 w-6 rounded-full" />
        )}
        <span className="truncate text-sm font-semibold">{card.fullName}</span>
        <span className="ml-auto shrink-0 text-xs text-muted">★ {formatStars(card.stars)}</span>
      </div>
      {card.description && <p className="mt-2 line-clamp-2 text-xs text-muted">{card.description}</p>}
      <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] text-muted">
        {card.language && <span className="rounded-full bg-surface-2 px-2 py-0.5">{card.language}</span>}
        {card.velocity24h ? <span className="rounded-full bg-success/10 px-2 py-0.5 text-success">↗ +{Math.round(card.velocity24h)}/day</span> : null}
        {card.pushedBy && <span className="rounded-full bg-accent/10 px-2 py-0.5 text-accent">🚀 @{card.pushedBy.login}</span>}
        {card.topics.slice(0, 2).map((t) => <span key={t} className="rounded-full bg-surface-2 px-2 py-0.5">{t}</span>)}
      </div>
    </a>
  );
}
