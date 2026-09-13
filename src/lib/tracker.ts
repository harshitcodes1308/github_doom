import { getClientId, getSessionId } from "./ids";

/**
 * Client event tracker. Buffers events client-side and flushes in batches —
 * never in the interaction path. Impressions/dwell come from an
 * IntersectionObserver the feed wires up; actions call track() directly.
 * sendBeacon carries the tail on page hide.
 */
export type TrackPayload = {
  repoFullName?: string;
  feedType?: string;
  position?: number;
  requestId?: string;
  candidateSource?: string;
  dwellMs?: number;
  metadata?: Record<string, unknown>;
};

type QueuedEvent = { type: string } & TrackPayload;

const queue: QueuedEvent[] = [];
let flushTimer: ReturnType<typeof setInterval> | null = null;
const FLUSH_EVERY = 8_000;
const MAX_BATCH = 40;

function ensureFlushLoop() {
  if (flushTimer || typeof window === "undefined") return;
  flushTimer = setInterval(() => void flush(), FLUSH_EVERY);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flush(true);
  });
  window.addEventListener("pagehide", () => void flush(true));
}

export function track(type: string, payload: TrackPayload = {}): void {
  if (typeof window === "undefined") return;
  queue.push({ type, ...payload });
  ensureFlushLoop();
  if (queue.length >= MAX_BATCH) void flush();
}

export async function flush(beacon = false): Promise<void> {
  if (typeof window === "undefined" || !queue.length) return;
  const events = queue.splice(0, MAX_BATCH);
  const body = JSON.stringify({ sessionId: getSessionId(), events });
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Client-Id": getClientId(),
    "X-Session-Id": getSessionId(),
  };
  if (beacon && navigator.sendBeacon) {
    navigator.sendBeacon("/api/events", new Blob([body], { type: "application/json" }));
    return;
  }
  try {
    await fetch("/api/events", { method: "POST", headers, body, keepalive: true });
  } catch {
    // analytics must never break the UX; drop silently (events are ephemeral)
  }
}

/**
 * Impression + dwell tracking for one card element. Call dispose() when the
 * card unmounts. Fires: impression (>=50% visible for >=1s), dwell (on exit,
 * total visible ms, capped), skip (dwell < 2.5s).
 */
export function observeCard(
  el: HTMLElement,
  data: { repoFullName: string; feedType: string; position: number; requestId?: string; candidateSource?: string },
): () => void {
  let visibleSince: number | null = null;
  let totalVisibleMs = 0;
  let impressed = false;
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
          if (visibleSince == null) visibleSince = Date.now();
        } else if (visibleSince != null) {
          totalVisibleMs += Date.now() - visibleSince;
          visibleSince = null;
          if (impressed) {
            track("dwell", {
              ...data,
              dwellMs: Math.min(120_000, totalVisibleMs),
            });
            if (totalVisibleMs < 2_500) {
              track("skip", { ...data, dwellMs: totalVisibleMs });
            }
          }
        }
      }
    },
    { threshold: [0, 0.5, 0.9] },
  );
  io.observe(el);

  // impression after 1s of >=50% visibility
  const t = setTimeout(() => {
    if (visibleSince != null && Date.now() - visibleSince >= 900) {
      impressed = true;
      track("impression", data);
    }
  }, 1_100);

  return () => {
    clearTimeout(t);
    io.disconnect();
  };
}
