import { currentUser, oauthConfigured } from "@/server/auth";

export async function GET() {
  const user = await currentUser();
  return Response.json({
    loggedIn: !!user,
    user: user ? { id: user.id, login: user.login, name: user.name, avatar: user.avatar } : null,
    oauthConfigured: oauthConfigured(),
  });
}
