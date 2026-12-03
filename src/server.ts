import { handle } from "./app.ts";
import { config } from "./config.ts";
import { needsSetup } from "./routes/setup.ts";
import { claimFilesOnDisk, ensureLocalWorkspace } from "./workspace/local.ts";
import { getSettings } from "./settings.ts";
import { migrate } from "./db/migrate.ts";
import { failStaleJobs } from "./jobs/queue.ts";
import { recordError } from "./ops/log.ts";
import { interruptProcessingStyles } from "./store.ts";
import { findSoffice } from "./util/exec.ts";

process.on("unhandledRejection", (reason) => {
  recordError(reason, { source: "server" }).catch(() => {});
});

function startServer() {
  try {
    return Bun.serve({ port: config.port, hostname: config.host, maxRequestBodySize: 300 * 1024 * 1024, idleTimeout: 0, fetch: (req, srv) => handle(req, srv) });
  } catch (e) {
    const message = (e as Error).message;
    if (/EADDRINUSE|in use/i.test(message) || (e as { code?: string }).code === "EADDRINUSE") {
      console.error(`Port ${config.port} is already in use. Stop the other process (lsof -nP -iTCP:${config.port} -sTCP:LISTEN) or set PORT.`);
    } else console.error(`Server failed to start: ${message}`);
    process.exit(1);
  }
}

try {
  const applied = await migrate();
  if (applied.length) console.log(`Database migrated: ${applied.join(", ")}`);
  const stale = await failStaleJobs("inline");
  if (stale) console.log(`Marked ${stale} interrupted request job(s) as failed`);
  await ensureLocalWorkspace();
  const claimed = await claimFilesOnDisk();
  if (claimed.decks || claimed.styles) console.log(`Added ${claimed.decks} deck(s) and ${claimed.styles} style(s) found in DATA_DIR`);
  await interruptProcessingStyles();
} catch (e) {
  console.error(`Database not ready: ${(e as Error).message}. Set DATABASE_URL and start Postgres (docker compose up -d).`);
  process.exit(1);
}

const server = startServer();

console.log(`Slidesmith on http://${config.host === "0.0.0.0" ? "localhost" : config.host}:${server.port}`);
console.log(`AI: ${config.openrouter.apiKey ? `on (style ${config.openrouter.styleModel}, text ${config.openrouter.textModel}, visuals ${getSettings().visualMode === "svg" ? "svg" : config.openrouter.imageModel}, provider ${config.openrouter.provider})` : "off, finish the setup page or add a key in Settings"}`);
if (needsSetup()) console.log(`First run: open ${config.appOrigin}/setup to connect an AI provider.`);
console.log(`LibreOffice: ${findSoffice() ?? "not found, PowerPoint files need it"}`);
if (config.appOrigin.startsWith("https://") && !config.trustProxy) console.warn("APP_ORIGIN is https but TRUST_PROXY is not true: behind a proxy every visitor looks like one address and shares the rate limits. Set TRUST_PROXY=true if a proxy terminates HTTPS.");
console.log("No login: anyone who can open this address can use Slidesmith and its AI key. Keep it on localhost or a private network, or put it behind a proxy with a password.");
