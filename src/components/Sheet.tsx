"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { track } from "@/lib/tracker";
import { timeAgo } from "@/lib/format";
import type { FeedRepo } from "./RepoCard";

/** Bottom-sheet shell with backdrop + Escape + focus trap-lite. */
export function Sheet({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <button aria-label="Close" className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="animate-sheet-up relative flex max-h-[82dvh] w-full max-w-xl flex-col rounded-t-2xl border border-line bg-surface">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h3 className="truncate text-sm font-semibold">{title}</h3>
          <button onClick={onClose} aria-label="Close" className="rounded-md px-2 py-1 text-muted hover:bg-surface-2 hover:text-ink">✕</button>
        </div>
        <div className="overflow-y-auto px-4 py-3">{children}</div>
      </div>
    </div>
  );
}

export function ReadmeSheet({ repo, onClose }: { repo: FeedRepo | null; onClose: () => void }) {
  const [html, setHtml] = useState<string | null>(null);
  const [htmlFor, setHtmlFor] = useState<string | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    if (!repo) return;
    let cancelled = false;
    const t0 = Date.now();
    api<{ html: string }>(`/api/readme?repo=${encodeURIComponent(repo.fullName)}`)
      .then((r) => {
        if (cancelled) return;
        setHtml(r.html);
        setHtmlFor(repo.fullName);
        const ms = Date.now() - t0;
        if (ms > 3000) track("readme_dwell", { repoFullName: repo.fullName, metadata: { ms } });
      })
      .catch(() => {
        if (!cancelled) setErr(true);
      });
    return () => {
      cancelled = true;
    };
  }, [repo]);

  return (
    <Sheet open={!!repo} onClose={onClose} title={`README · ${repo?.fullName ?? ""}`}>
      {repo && (
        <p className="mb-3 text-xs text-muted">
          <a href={repo.htmlUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline" onClick={() => track("openGithub", { repoFullName: repo.fullName })}>
            Open on GitHub ↗
          </a>
        </p>
      )}
      {err && <p className="py-6 text-center text-sm text-muted">README unavailable for this repo.</p>}
      {!err && (repo == null || htmlFor !== repo.fullName || html == null) && (
        <div className="space-y-2 py-2" aria-label="Loading README">
          {[90, 75, 60, 80, 40].map((w, i) => (
            <div key={i} className="h-3 animate-pulse rounded bg-surface-2" style={{ width: `${w}%` }} />
          ))}
        </div>
      )}
      {repo && html != null && htmlFor === repo.fullName && (
        // sanitized server-side (scripts/iframes/handlers stripped before storage)
        <div className="readme-html pb-4 text-sm" dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </Sheet>
  );
}

type CommentNode = {
  id: number;
  body: string;
  createdAt: string;
  votes: number;
  voted: boolean;
  isOp: boolean;
  user: { login: string; avatar: string | null; name: string | null };
  parentId: number | null;
  replies: CommentNode[];
};

export function CommentsSheet({
  repo,
  loggedIn,
  onClose,
  onCountChange,
}: {
  repo: FeedRepo | null;
  loggedIn: boolean;
  onClose: () => void;
  onCountChange?: (fullName: string, count: number) => void;
}) {
  const [roots, setRoots] = useState<CommentNode[]>([]);
  const [count, setCount] = useState(0);
  const [sort, setSort] = useState<"top" | "new">("top");
  const [body, setBody] = useState("");
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const load = (r: FeedRepo, s: "top" | "new") => {
    api<{ comments: CommentNode[]; count: number }>(`/api/comments?repo=${encodeURIComponent(r.fullName)}&sort=${s}`)
      .then((d) => {
        setRoots(d.comments);
        setCount(d.count);
        onCountChange?.(r.fullName, d.count);
      })
      .catch(() => {});
  };

  useEffect(() => {
    if (!repo) return;
    load(repo, sort);
    track("comment", { repoFullName: repo.fullName, metadata: { open: true } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, sort]);

  async function submit() {
    if (!repo || !body.trim()) return;
    setBusy(true);
    try {
      await api("/api/comments", {
        method: "POST",
        body: JSON.stringify({ repo: repo.fullName, body: body.trim(), parentId: replyTo ?? undefined }),
      });
      setBody("");
      setReplyTo(null);
      load(repo, sort);
    } catch (e) {
      alert((e as Error).message === "flagged_as_spam" ? "That looks like spam." : "Could not post comment.");
    } finally {
      setBusy(false);
    }
  }

  async function vote(commentId: number) {
    if (!loggedIn) { // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- /api/auth/login is an API route that 302s to GitHub; needs a full navigation
      window.location.assign("/api/auth/login"); return; }
    try {
      await api("/api/comments/vote", { method: "POST", body: JSON.stringify({ commentId }) });
      if (repo) load(repo, sort);
    } catch {
      /* ignore */
    }
  }

  const renderNode = (node: CommentNode, depth: number) => (
    <li key={node.id} className={depth ? "ml-4 border-l border-line pl-3" : ""}>
      <div className="rounded-lg bg-surface-2/60 px-3 py-2">
        <div className="flex items-center gap-2 text-xs text-muted">
          <span className="font-medium text-ink">{node.user.login}</span>
          {node.isOp && <span className="rounded bg-accent/15 px-1.5 text-accent">maintainer</span>}
          <span>· {timeAgo(node.createdAt)}</span>
        </div>
        <p className="mt-1 whitespace-pre-wrap text-sm">{node.body}</p>
        <div className="mt-1.5 flex gap-3 text-xs">
          <button className={`hover:text-ink ${node.voted ? "text-accent" : "text-muted"}`} onClick={() => vote(node.id)}>
            ▲ {node.votes}
          </button>
          {depth < 3 && (
            <button className="text-muted hover:text-ink" onClick={() => setReplyTo(node.id)}>reply</button>
          )}
        </div>
      </div>
      {node.replies.length > 0 && <ul className="mt-2 space-y-2">{node.replies.map((r) => renderNode(r, depth + 1))}</ul>}
    </li>
  );

  return (
    <Sheet open={!!repo} onClose={onClose} title={`Discussion · ${repo?.fullName ?? ""} (${count})`}>
      {repo && (
        <>
          <div className="mb-3 flex items-center gap-2 text-xs">
            {(["top", "new"] as const).map((s) => (
              <button
                key={s}
                onClick={() => setSort(s)}
                className={`rounded-full px-3 py-1 ${sort === s ? "bg-accent text-white" : "bg-surface-2 text-muted"}`}
              >
                {s === "top" ? "Top" : "New"}
              </button>
            ))}
          </div>

          {loggedIn ? (
            <div className="mb-4">
              {replyTo && <p className="mb-1 text-xs text-muted">replying — <button className="text-accent" onClick={() => setReplyTo(null)}>cancel</button></p>}
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={2}
                maxLength={1000}
                placeholder="Why is this cool? Has anyone tried it?"
                className="w-full resize-none rounded-lg border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent"
              />
              <button
                disabled={busy || !body.trim()}
                onClick={() => void submit()}
                className="mt-2 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40"
              >
                {busy ? "Posting…" : "Comment"}
              </button>
            </div>
          ) : (
            <p className="mb-4 rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-muted">
              <a href="/api/auth/login" className="text-accent">Sign in with GitHub</a> to join the discussion.
            </p>
          )}

          {roots.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">No comments yet. Start the conversation.</p>
          ) : (
            <ul className="space-y-2 pb-4">{roots.map((n) => renderNode(n, 0))}</ul>
          )}
        </>
      )}
    </Sheet>
  );
}
