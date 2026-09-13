import "dotenv/config";
import { discoverRepos, refreshRepoStats, recomputeVelocity } from "../src/server/ingest";
import { runMigrations } from "../src/server/db/migrate";

/** Local stand-in for the cron job: discover + refresh + velocity. */
async function main() {
  await runMigrations();
  const discovered = await discoverRepos();
  const refreshed = await refreshRepoStats();
  const velocity = await recomputeVelocity();
  console.log(JSON.stringify({ discovered, refreshed, velocity }));
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
