import { Nav } from "@/components/Nav";
import { ExploreGrids } from "@/components/ExploreGrids";

export const metadata = { title: "Explore — GitHub Doom" };

export default function ExplorePage() {
  return (
    <main className="min-h-dvh">
      <Nav />
      <div className="mx-auto max-w-5xl px-4 pb-16 pt-20">
        <h1 className="text-2xl font-semibold tracking-tight">Explore</h1>
        <p className="mt-1 text-sm text-muted">Intentional discovery beyond the feed — the rails update as the corpus grows.</p>
        <ExploreGrids />
      </div>
    </main>
  );
}
