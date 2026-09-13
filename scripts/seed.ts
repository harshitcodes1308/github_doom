import "dotenv/config";
import { runMigrations } from "../src/server/db/migrate";
import { seedCorpus } from "../src/server/seed-data";
import { logger } from "../src/server/logger";

/**
 * Manual seed entry point. NOTE: when using the local PGlite dev DB, run this
 * WITHOUT the dev server holding the database (PGlite is single-process).
 * Inside `next dev` the app seeds itself automatically on first request.
 */
async function main() {
  await runMigrations();
  const n = await seedCorpus();
  logger.info("seed done", { repos: n });
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
