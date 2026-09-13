import { Nav } from "@/components/Nav";
import { currentUser } from "@/server/auth";
import { RecoDebugger } from "@/components/RecoDebugger";

export const metadata = { title: "Recommender debugger — GitHub Doom" };

export default async function AdminRecoPage() {
  const user = await currentUser();
  if (!user?.isAdmin) {
    return (
      <main className="min-h-dvh">
        <Nav />
        <div className="flex h-dvh flex-col items-center justify-center gap-2 text-center">
          <div className="text-4xl">🔒</div>
          <p className="text-sm text-muted">Admin only. Set ADMIN_LOGINS env (comma-separated logins) to grant access.</p>
        </div>
      </main>
    );
  }
  return (
    <main className="min-h-dvh">
      <Nav />
      <div className="mx-auto max-w-5xl px-4 pb-16 pt-20">
        <h1 className="text-2xl font-semibold tracking-tight">Recommender debugger</h1>
        <p className="mt-1 text-sm text-muted">Live recommendation requests with per-candidate features — the X-ray for the feed.</p>
        <RecoDebugger />
      </div>
    </main>
  );
}
