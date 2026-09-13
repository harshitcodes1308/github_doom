import { currentUser, currentGithubToken } from "@/server/auth";
import { jerr } from "@/server/api";
import { ghFetch } from "@/server/github";

/** The caller's public repos for the daily-push picker (live GitHub, cached 5 min). */
export async function GET() {
  const token = await currentGithubToken();
  const user = await currentUser();
  if (!token || !user) return jerr(401, "not_connected");
  try {
    const repos = await ghFetch<Array<{
      full_name: string;
      name: string;
      description: string | null;
      language: string | null;
      stargazers_count: number;
      private: boolean;
      pushed_at: string;
    }>>("/user/repos?type=owner&sort=pushed&per_page=50", { token, ttlMs: 5 * 60_000 });
    return Response.json({
      repos: repos
        .filter((r) => !r.private)
        .map((r) => ({
          fullName: r.full_name,
          name: r.name,
          description: r.description,
          language: r.language,
          stars: r.stargazers_count,
        })),
    });
  } catch {
    return jerr(502, "github_error");
  }
}
