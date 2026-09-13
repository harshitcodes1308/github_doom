import { destroySession } from "@/server/auth";
import { assertSameOrigin, jerr } from "@/server/api";

export async function POST(req: Request) {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  await destroySession();
  return Response.json({ ok: true });
}
