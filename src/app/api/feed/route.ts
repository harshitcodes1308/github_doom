import { currentUser } from "@/server/auth";
import { assertSameOrigin, jerr } from "@/server/api";
import { buildFeed, type FeedTab } from "@/server/reco/feed";
import { limited } from "@/server/rate-limit";
import { ensureSeeded } from "@/server/seed-data";

const TABS: FeedTab[] = ["foryou", "rising", "fresh", "following"];

export async function GET(req: Request) {
  // dev convenience: first request on an empty local DB seeds the corpus
  await ensureSeeded();
  const url = new URL(req.url);
  const tab = (url.searchParams.get("tab") || "foryou") as FeedTab;
  if (!TABS.includes(tab)) return jerr(400, "bad_tab");
  const cursor = Number(url.searchParams.get("cursor") || "0");
  if (!Number.isInteger(cursor) || cursor < 0 || cursor > 5000) return jerr(400, "bad_cursor");

  const user = await currentUser();
  // stable anonymous identity from the client (localStorage), NOT a fingerprint
  const clientId = url.searchParams.get("client")?.slice(0, 64) || null;
  if (!user && !clientId && tab !== "foryou") return jerr(401, "not_connected");
  const sessionId = req.headers.get("x-session-id")?.slice(0, 80) || clientId || "anon";

  const rl = await limited(`feed:${user ? `u${user.id}` : `c${clientId ?? "anon"}`}`, 60, 60_000);
  if (rl) return rl;

  const feed = await buildFeed({ userId: user?.id ?? null, clientId, sessionId, tab, cursor });
  void assertSameOrigin; // GET only
  return Response.json(feed);
}
