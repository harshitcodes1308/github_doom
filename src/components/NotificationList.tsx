"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/format";

type Notif = {
  id: number;
  type: string;
  createdAt: string;
  read: boolean;
  entityType: string;
  actor: { login: string; avatar: string | null; name: string | null };
  repoFullName: string | null;
};

const COPY: Record<string, (n: Notif) => React.ReactNode> = {
  follow: (n) => <><b>{n.actor.login}</b> followed you</>,
  comment_reply: (n) => <><b>{n.actor.login}</b> replied to your comment{n.repoFullName ? <> on {n.repoFullName}</> : null}</>,
  comment_upvote: (n) => <><b>{n.actor.login}</b> upvoted your comment</>,
};

export function NotificationList() {
  const [items, setItems] = useState<Notif[] | null>(null);

  useEffect(() => {
    api<{ notifications: Notif[] }>("/api/notifications")
      .then((r) => setItems(r.notifications))
      .catch(() => setItems([]));
    void api("/api/notifications", { method: "POST" }); // mark read on open
  }, []);

  if (items == null) return <div className="mt-6 h-24 animate-pulse rounded-xl bg-surface" />;
  if (!items.length)
    return (
      <p className="mt-6 rounded-xl border border-dashed border-line p-8 text-center text-sm text-muted">
        Quiet in here. Push a repo, post comments, and the bell will ring.
      </p>
    );

  return (
    <ul className="mt-6 space-y-2">
      {items.map((n) => (
        <li key={n.id} className={`flex items-center gap-3 rounded-xl border p-3 ${n.read ? "border-line bg-surface/50" : "border-accent/40 bg-accent/5"}`}>
          {n.actor.avatar && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={n.actor.avatar} alt="" className="h-8 w-8 rounded-full" />
          )}
          <div className="min-w-0 flex-1 text-sm">
            {(COPY[n.type] ?? (() => <>{n.type}</>))(n)}
            {n.entityType === "repo" && n.repoFullName && (
              <Link href={`/?tab=foryou`} className="ml-1 text-accent hover:underline">{n.repoFullName}</Link>
            )}
          </div>
          <span className="shrink-0 text-xs text-muted">{timeAgo(n.createdAt)}</span>
        </li>
      ))}
    </ul>
  );
}
