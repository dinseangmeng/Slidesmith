import { resolve } from "node:path";
import { PROVIDERS, type ProviderId } from "./ai/providers.ts";
import { activeApiKey, getSettings } from "./settings.ts";

export const config = {
  dataDir: resolve(process.env.DATA_DIR ?? "./data"),
  port: Number(process.env.PORT ?? 3030),
  databaseUrl: process.env.DATABASE_URL ?? "",
  appOrigin: (process.env.APP_ORIGIN ?? `http://localhost:${Number(process.env.PORT ?? 3030)}`).replace(/\/$/, ""),
  trustProxy: process.env.TRUST_PROXY === "true",
  adminEmails: (process.env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean),
  auth: {
    cookieName: "sm_session",
    sessionTtlDays: Number(process.env.SESSION_TTL_DAYS ?? 30),
    cookieSecure: process.env.COOKIE_SECURE === "true",
    minPasswordLength: 8,
  },
  mail: {
    resendApiKey: process.env.RESEND_API_KEY ?? "",
    from: process.env.MAIL_FROM ?? "",
  },
  maxSlidesPerDeck: Math.max(1, Number(process.env.MAX_SLIDES_PER_DECK ?? 60) || 60),
  worker: {
    concurrency: Number(process.env.WORKER_CONCURRENCY ?? 2),
    pollMs: Number(process.env.WORKER_POLL_MS ?? 1000),
  },
  openrouter: {
    get provider(): ProviderId {
      return getSettings().aiProvider;
    },
    get baseUrl(): string {
      return PROVIDERS[getSettings().aiProvider].baseUrl;
    },
    get apiKey(): string {
      return activeApiKey() ?? "";
    },
    get supervisorModel(): string {
      return getSettings().supervisorModel;
    },
    get styleModel(): string {
      return getSettings().styleModel;
    },
    get textModel(): string {
      return getSettings().textModel;
    },
    get imageModel(): string {
      return getSettings().imageModel;
    },
    appName: "Slidesmith",
  },
  ingest: {
    maxReferencePages: Number(process.env.MAX_REFERENCE_PAGES ?? 10),
    renderWidth: 1280,
    maxTextCharsPerPage: 1200,
    maxLogoCandidates: 4,
    sofficeTimeoutMs: 180_000,
  },
};
