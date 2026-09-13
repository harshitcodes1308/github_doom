"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type Candidate = {
  repoId: number;
  score: number;
  source: string;
  reason: string;
  exploration: boolean;
  features: Record<string, number>;
};

type Request = {
  id: string;
  subject: string;
  feedType: string;
  modelVersion: string;
  createdAt: string;
  returnedCount: number;
  candidates: Candidate[];
};

export function RecoDebugger() {
  const [requests, setRequests] = useState<Request[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    api<{ requests: Request[] }>("/api/admin/reco-debug").then((r) => setRequests(r.requests)).catch(() => setRequests([]));
  }, []);

  if (requests == null) return <div className="mt-6 h-32 animate-pulse rounded-xl bg-surface" />;
  if (!requests.length)
    return <p className="mt-6 rounded-xl border border-dashed border-line p-8 text-center text-sm text-muted">No recommendation requests yet — scroll the feed first.</p>;

  return (
    <div className="mt-6 space-y-3">
      {requests.map((r) => (
        <div key={r.id} className="rounded-xl border border-line bg-surface">
          <button
            className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm"
            onClick={() => setOpenId(openId === r.id ? null : r.id)}
            aria-expanded={openId === r.id}
          >
            <span className="font-mono text-xs text-muted">{r.createdAt.slice(11, 19)}</span>
            <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs">{r.feedType}</span>
            <span className="text-xs text-muted">{r.subject}</span>
            <span className="ml-auto text-xs text-muted">
              {r.candidates.length} candidates · {r.returnedCount} served · {r.modelVersion}
            </span>
          </button>
          {openId === r.id && (
            <div className="overflow-x-auto border-t border-line px-4 py-3">
              <table className="w-full text-left text-xs">
                <thead className="text-muted">
                  <tr>
                    <th className="py-1 pr-3">repo</th>
                    <th className="py-1 pr-3">source</th>
                    <th className="py-1 pr-3">score</th>
                    <th className="py-1 pr-3">top features</th>
                    <th className="py-1">reason</th>
                  </tr>
                </thead>
                <tbody className="font-mono">
                  {r.candidates.slice(0, 25).map((c) => (
                    <tr key={c.repoId} className="border-t border-line/50">
                      <td className="py-1.5 pr-3">{c.repoId}{c.exploration && <span className="ml-1 text-accent">⚡</span>}</td>
                      <td className="py-1.5 pr-3 text-muted">{c.source}</td>
                      <td className="py-1.5 pr-3">{c.score.toFixed(3)}</td>
                      <td className="py-1.5 pr-3 text-muted">
                        {Object.entries(c.features).filter(([, v]) => v > 0.05).sort((a, b) => b[1] - a[1]).slice(0, 4)
                          .map(([k, v]) => `${k}:${v.toFixed(2)}`).join(" ")}
                      </td>
                      <td className="py-1.5 text-muted">{c.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
