import { Nav } from "@/components/Nav";
import { redirect } from "next/navigation";
import { currentUser } from "@/server/auth";
import { SavesList } from "@/components/SavesList";

export const metadata = { title: "Saves — GitHub Doom" };

export default async function SavesPage() {
  const user = await currentUser();
  if (!user) redirect("/");
  return (
    <main className="min-h-dvh">
      <Nav />
      <div className="mx-auto max-w-3xl px-4 pb-16 pt-20">
        <h1 className="text-2xl font-semibold tracking-tight">Saved repositories</h1>
        <p className="mt-1 text-sm text-muted">Private bookmarks. Your taste profile learned from every save.</p>
        <SavesList />
      </div>
    </main>
  );
}
