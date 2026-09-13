import { appToken, ghFetchText, validRepoName } from "@/server/github";
import { jerr } from "@/server/api";
import { currentUser, currentGithubToken } from "@/server/auth";
import sanitizeHtml from "sanitize-html";

/**
 * GitHub-rendered README, sanitized server-side. GitHub's markup output is
 * trustworthy-ish but never trusted blind: strip scripts/iframes/styles and
 * event handlers while keeping code blocks, links, tables, images.
 */
const sanitizeOpts: sanitizeHtml.IOptions = {
  allowedTags: [
    ...sanitizeHtml.defaults.allowedTags,
    "img", "h1", "h2", "details", "summary", "picture", "source",
  ],
  allowedSchemes: ["http", "https", "mailto"],
  allowedAttributes: {
    ...sanitizeHtml.defaults.allowedAttributes,
    img: ["src", "alt", "width", "height", "loading"],
    a: ["href", "name", "target", "rel"],
    code: ["class"],
    span: ["class"],
    div: ["class"],
    source: ["srcset", "media"],
  },
  allowProtocolRelative: false,
  transformTags: {
    a: (tagName, attribs) => ({
      tagName: "a",
      attribs: { ...attribs, rel: "noopener noreferrer nofollow", target: "_blank" },
    }),
  },
  exclusiveFilter: (frame) =>
    frame.tag === "img" && typeof frame.attribs.src === "string" && frame.attribs.src.startsWith("data:"),
};

export async function GET(req: Request) {
  const repo = new URL(req.url).searchParams.get("repo") || "";
  if (!validRepoName(repo)) return jerr(400, "bad_repo");
  const token = (await currentGithubToken()) || appToken();
  try {
    const html = await ghFetchText(`/repos/${repo}/readme`, { token });
    return Response.json({ html: sanitizeHtml(html, sanitizeOpts) });
  } catch (e) {
    const status = (e as { status?: number }).status ?? 502;
    return jerr(status === 404 ? 404 : 502, "readme_unavailable");
  }
}
