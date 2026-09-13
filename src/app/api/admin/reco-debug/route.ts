import { currentUser } from "@/server/auth";
import { jerr } from "@/server/api";
import { db } from "@/server/db";
import { recommendationRequests } from "@/server/db/schema";
import { desc, eq, sql } from "drizzle-orm";

/** Recommender debugger: recent requests with stored candidates + feature breakdowns. Admin-only. */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user?.isAdmin) return jerr(403, "forbidden");
  const subject = new URL(req.url).searchParams.get("subject");
  const rows = subject
    ? await db.select().from(recommendationRequests).where(eq(recommendationRequests.subject, subject)).orderBy(desc(recommendationRequests.createdAt)).limit(10)
    : await db.select().from(recommendationRequests).orderBy(desc(recommendationRequests.createdAt)).limit(10);
  return Response.json({ requests: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) });
}
