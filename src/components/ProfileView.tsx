"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { formatStars, timeAgo } from "@/lib/format";

type Profile = {
  isSelf: boolean;
  profile: { login: string; name: string | null; avatar: string | null; bio: string | null; htmlUrl: string; followers: number; publicRepos: number };
  platformFollowers: number;
  platformFollowing: number;
  isFollowing: boolean;
  pushes: Array<{ fullName: string; name: string; description: string | null; language: string | null; stars: number; topics: string[]; htmlUrl: string; submittedAt: string }>;
};

export function ProfileView({ login }: { login: string }) {
  const [p, setP] = useState<Profile | null>(null);
  const [following, setFollowing] = useState(false);

  useEffect(() => {
    api<Profile>(`/api/profile?login=${encodeURIComponent(login)}`)
      .then((d) => {
        setP(d);
        setFollowing(d.isFollowing);
      })
      .catch(() => setP(null));
  }, [login]);

  if (!p) return <div className="mx-auto mt-20 h-32 max-w-3xl animate-pulse rounded-xl bg-surface" />;

  async function toggleFollow() {
    try {
      const r = await api<{ following: boolean }>(`/api/follow?login=${encodeURIComponent(login)}`, { method: "POST" });
      setFollowing(r.following);
    } catch {
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- /api/auth/login is an API route that 302s to GitHub; needs a full navigation
      window.location.assign("/api/auth/login");
    }
  }

  return (
    <div className="mx-auto max-w-3xl px-4 pb-16 pt-20">
      <header className="flex items-start gap-4">
        {p.profile.avatar && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={p.profile.avatar} alt="" className="h-16 w-16 rounded-full border border-line" />
        )}
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold">{p.profile.name || p.profile.login}</h1>
          <p className="text-sm text-muted">@{p.profile.login}</p>
          {p.profile.bio && <p className="mt-2 text-sm">{p.profile.bio}</p>}
          <p className="mt-2 text-xs text-muted">
            {formatStars(p.platformFollowers)} platform followers · {p.platformFollowing} following ·{" "}
            <a href={p.profile.htmlUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
              GitHub ↗
            </a>
          </p>
        </div>
        {!p.isSelf && (
          <button
            onClick={() => void toggleFollow()}
            className={`rounded-md px-4 py-1.5 text-sm font-medium ${following ? "border border-line bg-surface text-muted" : "bg-accent text-white"}`}
          >
            {following ? "Following" : "Follow"}
          </button>
        )}
      </header>

      <section className="mt-8">
        <h2 className="text-sm font-semibold text-muted uppercase tracking-wide">Pushed repos</h2>
        {p.pushes.length === 0 ? (
          <p className="mt-3 rounded-xl border border-dashed border-line p-6 text-center text-sm text-muted">
            No pushes yet — one owned repo per day enters the discovery pool.
          </p>
        ) : (
          <ul className="mt-3 space-y-3">
            {p.pushes.map((push) => (
              <li key={push.fullName} className="rounded-xl border border-line bg-surface p-4">
                <div className="flex items-center gap-2 text-sm">
                  <a href={push.htmlUrl} target="_blank" rel="noopener noreferrer" className="font-semibold hover:text-accent">
                    {push.fullName}
                  </a>
                  <span className="text-muted">★ {formatStars(push.stars)}</span>
                  <span className="ml-auto text-xs text-muted">{timeAgo(push.submittedAt)}</span>
                </div>
                {push.description && <p className="mt-1 text-xs text-muted">{push.description}</p>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
