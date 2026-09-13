import { Nav } from "@/components/Nav";
import { redirect } from "next/navigation";
import { currentUser } from "@/server/auth";
import { NotificationList } from "@/components/NotificationList";

export const metadata = { title: "Notifications — GitHub Doom" };

export default async function NotificationsPage() {
  const user = await currentUser();
  if (!user) redirect("/");
  return (
    <main className="min-h-dvh">
      <Nav />
      <div className="mx-auto max-w-2xl px-4 pb-16 pt-20">
        <h1 className="text-2xl font-semibold tracking-tight">Notifications</h1>
        <NotificationList />
      </div>
    </main>
  );
}
