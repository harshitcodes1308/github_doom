import { upsertRepo, recordSnapshot, recomputeVelocity } from "./ingest";
import { runMigrations } from "./db/migrate";
import { logger } from "./logger";

type Seed = {
  fullName: string;
  description: string;
  language: string;
  topics: string[];
  stars: number;
  forks: number;
  createdDaysAgo: number;
  pushedDaysAgo: number;
  license: string;
  homepage?: string;
};

const SEEDS: Seed[] = [
  { fullName: "vercel/next.js", description: "The React Framework for the Web.", language: "JavaScript", topics: ["react", "nextjs", "framework", "ssr"], stars: 132000, forks: 28500, createdDaysAgo: 2900, pushedDaysAgo: 0, license: "MIT", homepage: "https://nextjs.org" },
  { fullName: "facebook/react", description: "The library for web and native user interfaces.", language: "JavaScript", topics: ["react", "ui", "frontend", "declarative"], stars: 235000, forks: 48000, createdDaysAgo: 5000, pushedDaysAgo: 0, license: "MIT", homepage: "https://react.dev" },
  { fullName: "rust-lang/rust", description: "Empowering everyone to build reliable and efficient software.", language: "Rust", topics: ["rust", "compiler", "systems", "language"], stars: 103000, forks: 13300, createdDaysAgo: 4900, pushedDaysAgo: 0, license: "MIT OR Apache-2.0", homepage: "https://www.rust-lang.org" },
  { fullName: "tailwindlabs/tailwindcss", description: "A utility-first CSS framework for rapid UI development.", language: "TypeScript", topics: ["css", "tailwind", "design-systems", "ui"], stars: 88000, forks: 4500, createdDaysAgo: 2600, pushedDaysAgo: 1, license: "MIT", homepage: "https://tailwindcss.com" },
  { fullName: "ollama/ollama", description: "Get up and running with large language models locally.", language: "Go", topics: ["ai", "llm", "inference", "local"], stars: 105000, forks: 8400, createdDaysAgo: 800, pushedDaysAgo: 0, license: "MIT", homepage: "https://ollama.com" },
  { fullName: "stellar/stellar-core", description: "Stellar's core software: a distributed, open-source payments network.", language: "C++", topics: ["blockchain", "payments", "networking"], stars: 3500, forks: 1300, createdDaysAgo: 3200, pushedDaysAgo: 0, license: "Apache-2.0" },
  { fullName: "sharkdp/fd", description: "A simple, fast and user-friendly alternative to 'find'.", language: "Rust", topics: ["cli", "search", "terminal", "productivity"], stars: 36000, forks: 900, createdDaysAgo: 3100, pushedDaysAgo: 3, license: "MIT OR Apache-2.0" },
  { fullName: "BurntSushi/ripgrep", description: "ripgrep recursively searches directories for a regex pattern.", language: "Rust", topics: ["cli", "search", "regex", "terminal"], stars: 50000, forks: 2000, createdDaysAgo: 3500, pushedDaysAgo: 5, license: "MIT" },
  { fullName: "tursodatabase/libsql", description: "libSQL is a fork of SQLite that is both a drop-in replacement and an extension.", language: "C", topics: ["database", "sqlite", "sql", "embedded"], stars: 14000, forks: 500, createdDaysAgo: 1200, pushedDaysAgo: 0, license: "MIT" },
  { fullName: "pola-rs/polars", description: "Dataframes powered by a multithreaded, vectorized query engine, written in Rust.", language: "Rust", topics: ["data", "dataframe", "analytics", "performance"], stars: 33000, forks: 2100, createdDaysAgo: 1900, pushedDaysAgo: 0, license: "MIT" },
  { fullName: "huggingface/transformers", description: "State-of-the-art Machine Learning for JAX, PyTorch and TensorFlow.", language: "Python", topics: ["ai", "ml", "transformers", "nlp"], stars: 142000, forks: 28500, createdDaysAgo: 2800, pushedDaysAgo: 0, license: "Apache-2.0", homepage: "https://huggingface.co/transformers" },
  { fullName: "vllm-project/vllm", description: "A high-throughput and memory-efficient inference and serving engine for LLMs.", language: "Python", topics: ["ai", "llm", "inference", "gpu"], stars: 47000, forks: 7300, createdDaysAgo: 900, pushedDaysAgo: 0, license: "Apache-2.0", homepage: "https://vllm.ai" },
  { fullName: "sindresorhus/hyperlink", description: "A fast, multi-threaded link checker for developers.", language: "TypeScript", topics: ["cli", "links", "checker", "productivity"], stars: 600, forks: 40, createdDaysAgo: 2100, pushedDaysAgo: 40, license: "MIT" },
  { fullName: "zed-industries/zed", description: "Code at the speed of thought — a high-performance, multiplayer code editor.", language: "Rust", topics: ["editor", "devtools", "performance", "collaboration"], stars: 58000, forks: 3200, createdDaysAgo: 1800, pushedDaysAgo: 0, license: "GPL-3.0 OR AGPL-3.0", homepage: "https://zed.dev" },
  { fullName: "f/awesome-chatgpt-prompts", description: "This repo includes ChatGPT prompt curation to use ChatGPT better.", language: "HTML", topics: ["ai", "prompts", "chatgpt", "learning"], stars: 125000, forks: 16500, createdDaysAgo: 1300, pushedDaysAgo: 12, license: "CC0-1.0" },
  { fullName: "junegunn/fzf", description: "A command-line fuzzy finder.", language: "Go", topics: ["cli", "fuzzy-search", "terminal", "productivity"], stars: 68000, forks: 2500, createdDaysAgo: 3800, pushedDaysAgo: 1, license: "MIT" },
  { fullName: "astral-sh/uv", description: "An extremely fast Python package and project manager, written in Rust.", language: "Rust", topics: ["python", "cli", "package-manager", "devtools"], stars: 42000, forks: 1200, createdDaysAgo: 900, pushedDaysAgo: 0, license: "MIT OR Apache-2.0" },
  { fullName: "mermaid-js/mermaid", description: "Generation of diagrams like flowcharts and sequence diagrams from text.", language: "TypeScript", topics: ["diagrams", "visualization", "markdown", "documentation"], stars: 76000, forks: 7000, createdDaysAgo: 3300, pushedDaysAgo: 1, license: "MIT", homepage: "https://mermaid.js.org" },
  { fullName: "supabase/supabase", description: "The open source Firebase alternative — Postgres, auth, storage, realtime.", language: "TypeScript", topics: ["database", "postgres", "backend", "self-hosted"], stars: 82000, forks: 7600, createdDaysAgo: 1900, pushedDaysAgo: 0, license: "Apache-2.0", homepage: "https://supabase.com" },
  { fullName: "dani-garcia/vaultwarden", description: "Unofficial Bitwarden compatible server written in Rust, formerly known as bitwarden_rs.", language: "Rust", topics: ["self-hosted", "security", "password-manager", "server"], stars: 44000, forks: 2100, createdDaysAgo: 2900, pushedDaysAgo: 1, license: "AGPL-3.0" },
  { fullName: "golang/go", description: "The Go programming language.", language: "Go", topics: ["go", "language", "compiler", "systems"], stars: 128000, forks: 18000, createdDaysAgo: 4700, pushedDaysAgo: 0, license: "BSD-3-Clause", homepage: "https://go.dev" },
  { fullName: "arendst/Tasmota", description: "Alternative firmware for ESP devices with easy configuration using webUI, OTA updates, automation using timers or rules.", language: "C++", topics: ["iot", "esp8266", "smart-home", "self-hosted"], stars: 23000, forks: 7900, createdDaysAgo: 3300, pushedDaysAgo: 0, license: "GPL-3.0" },
  { fullName: "godotengine/godot", description: "Godot Engine — Multi-platform 2D and 3D game engine.", language: "C++", topics: ["game", "engine", "gamedev", "editor"], stars: 92000, forks: 21000, createdDaysAgo: 3800, pushedDaysAgo: 0, license: "MIT", homepage: "https://godotengine.org" },
  { fullName: "qdrant/qdrant", description: "High-performance, massive-scale Vector Database for the next generation of AI.", language: "Rust", topics: ["database", "vector", "ai", "search"], stars: 23000, forks: 1600, createdDaysAgo: 2000, pushedDaysAgo: 0, license: "Apache-2.0", homepage: "https://qdrant.tech" },
  { fullName: "biomejs/biome", description: "Format, lint, and more — Toolchain of the web, in one fast Rust binary.", language: "Rust", topics: ["linter", "formatter", "javascript", "devtools"], stars: 18000, forks: 600, createdDaysAgo: 1500, pushedDaysAgo: 0, license: "MIT OR Apache-2.0", homepage: "https://biomejs.dev" },
];

/**
 * Idempotent dev bootstrap: migrations + seed corpus (with backdated snapshot
 * history so velocity is real) when the repos table is empty. Runs inside the
 * app process — PGlite is single-process, so seeding must NOT be a separate
 * process while `next dev` holds the DB. Prod ingestion happens via cron.
 */
let bootstrapped = false;

export async function ensureSeeded(): Promise<void> {
  if (bootstrapped) return;
  bootstrapped = true;
  await runMigrations();
  const { db } = await import("./db");
  const { repos } = await import("./db/schema");
  const { sql } = await import("drizzle-orm");
  const res = await db.execute(sql`SELECT COUNT(*)::int AS n FROM repos`);
  const rows = (res as unknown as { rows?: Array<{ n: number }> }).rows ?? [];
  if ((rows[0]?.n ?? 0) > 0) return;
  logger.info("empty corpus — seeding");
  await seedCorpus();
}

export async function seedCorpus(): Promise<number> {
  let n = 0;
  for (const s of SEEDS) {
    const now = Date.now();
    const stars24hAgo = Math.max(0, s.stars - Math.round(s.stars * 0.002));
    const repoId = await upsertRepo({
      fullName: s.fullName,
      ownerLogin: s.fullName.split("/")[0]!,
      name: s.fullName.split("/")[1]!,
      description: s.description,
      language: s.language,
      topics: s.topics,
      stars: s.stars,
      forks: s.forks,
      openIssues: Math.round(s.stars / 40),
      githubCreatedAt: new Date(now - s.createdDaysAgo * 86400000),
      githubPushedAt: new Date(now - s.pushedDaysAgo * 86400000),
      htmlUrl: `https://github.com/${s.fullName}`,
      homepage: s.homepage ?? null,
      license: s.license,
      hasReadme: true,
      ingestSource: "seed",
      seed: true,
      takeSnapshot: true,
    });
    await recordSnapshot(repoId, stars24hAgo, Math.max(0, s.forks - 10), Math.round(s.stars / 40), new Date(now - 26 * 3600_000));
    n++;
  }
  await recomputeVelocity(n);
  logger.info("seed complete", { repos: n });
  return n;
}
