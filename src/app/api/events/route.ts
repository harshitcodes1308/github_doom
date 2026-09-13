import { currentUser } from "@/server/auth";
import { assertSameOrigin, jerr } from "@/server/api";
import { batchSchema, eventRateLimit, ingestEventBatch } from "@/server/events";

export async function POST(req: Request) {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const user = await currentUser();
  const clientId = req.headers.get("x-client-id")?.slice(0, 64) || null;
  if (!user && !clientId) return jerr(400, "missing_subject");

  const subjectKey = user ? `u${user.id}` : `c${clientId}`;
  const rl = await eventRateLimit(subjectKey);
  if (rl) return rl;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jerr(400, "bad_json");
  }
  const parsed = batchSchema.safeParse(body);
  if (!parsed.success) return jerr(400, "bad_batch");

  const sessionId = parsed.data.sessionId;
  const n = await ingestEventBatch({ userId: user?.id ?? null, clientId }, sessionId, parsed.data);
  return new Response(null, { status: 204 });
  void n;
}
