"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { formatStars } from "@/lib/format";

type Save = {
  fullName: string;
  name: string;
  ownerLogin: string;
  ownerAvatar: string | null;
  description: string | null;
  language: string | null;
  topics: string[];
  stars: number;
  htmlUrl: string;
  savedAt: string | null;
};

export function SavesList() {
  const [saves, setSaves] = useState<Save[] | null>(null);
  useEffect(() => {
    api<{ saves: Save[] }>("/api/saves").then((r) => setSaves(r.saves)).catch(() => setSaves([]));
  }, []);

  if (saves == null) return <div className="mt-6 h-24 animate-pulse rounded-xl bg-surface" />;
  if (!saves.length)
    return (
      <p className="mt-6 rounded-xl border border-dashed border-line p-8 text-center text-sm text-muted">
        Nothing saved yet. Long-press 📑 or tap the save button on any card.
      </p>
    );

  return (
    <ul className="mt-6 space-y-3">
      {saves.map((s) => (
        <li key={s.fullName} className="rounded-xl border border-line bg-surface p-4">
          <div className="flex items-center gap-2">
            {s.ownerAvatar && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={s.ownerAvatar} alt="" className="h-6 w-6 rounded-full" />
            )}
            <a href={s.htmlUrl} target="_blank" rel="noopener noreferrer" className="truncate text-sm font-semibold hover:text-accent">
              {s.fullName}
            </a>
            <span className="ml-auto text-xs text-muted">★ {formatStars(s.stars)}</span>
          </div>
          {s.description && <p className="mt-1.5 line-clamp-2 text-xs text-muted">{s.description}</p>}
        </li>
      ))}
    </ul>
  );
}
