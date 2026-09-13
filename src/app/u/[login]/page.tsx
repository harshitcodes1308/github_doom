import { Nav } from "@/components/Nav";
import { ProfileView } from "@/components/ProfileView";
import { db } from "@/server/db";
import { users } from "@/server/db/schema";
import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";

export default async function ProfilePage({ params }: { params: Promise<{ login: string }> }) {
  const { login } = await params;
  const user = (await db.select().from(users).where(eq(users.login, login.toLowerCase())).limit(1))[0];
  if (!user) notFound();
  return (
    <main className="min-h-dvh">
      <Nav />
      <ProfileView login={login.toLowerCase()} />
    </main>
  );
}
