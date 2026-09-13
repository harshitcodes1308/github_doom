import { Nav } from "@/components/Nav";
import { Feed } from "@/components/Feed";
import { currentUser, oauthConfigured } from "@/server/auth";

/**
 * The feed. Logged-out visitors start scrolling immediately (small intro banner
 * overlays the first card — value before auth). Personalization works even for
 * anonymous sessions via the client id.
 */
export default async function Home({ searchParams }: { searchParams: Promise<{ tab?: string; auth_error?: string }> }) {
  const params = await searchParams;
  const user = await currentUser();

  return (
    <main>
      <Nav />
      {params.auth_error && (
        <div className="fixed inset-x-0 top-24 z-50 mx-auto w-fit rounded-lg border border-danger/40 bg-danger/10 px-4 py-2 text-sm text-danger">
          GitHub sign-in failed ({params.auth_error}). Please try again.
        </div>
      )}
      {!user && (
        <div className="pointer-events-none fixed inset-x-0 bottom-20 z-20 mx-auto w-fit rounded-full border border-line bg-surface/90 px-4 py-2 text-center text-xs text-muted shadow-lg backdrop-blur">
          Your new GitHub rabbit hole —{" "}
          {oauthConfigured() ? (
            <a href="/api/auth/login" className="pointer-events-auto text-accent">sign in to star for real</a>
          ) : (
            <span>browsing as guest</span>
          )}
        </div>
      )}
      <Feed initialTab={params.tab ?? "foryou"} loggedIn={!!user} />
    </main>
  );
}
