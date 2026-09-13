import "dotenv/config";
import { runMigrations } from "../src/server/db/migrate";
import { logger } from "../src/server/logger";

runMigrations()
  .then(({ appliedKeys }) => {
    logger.info("migration check complete", { applied: appliedKeys });
    process.exit(0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
