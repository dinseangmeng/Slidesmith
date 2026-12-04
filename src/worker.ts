import { closeDb } from "./db/client.ts";
import { migrate } from "./db/migrate.ts";
import { ensureLocalWorkspace } from "./workspace/local.ts";
import { startWorkerLoop } from "./jobs/workerLoop.ts";
import { recordError } from "./ops/log.ts";

process.on("unhandledRejection", (reason) => {
  recordError(reason, { source: "worker" }).catch(() => {});
});

async function main() {
  await migrate();
  await ensureLocalWorkspace();
  const worker = await startWorkerLoop();

  const shutdown = async () => {
    console.log("[worker] stopping, waiting for running jobs");
    await worker.stop();
    await closeDb();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

await main();
