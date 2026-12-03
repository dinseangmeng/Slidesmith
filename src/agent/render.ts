import { currentContext } from "../auth/context.ts";
import { config } from "../config.ts";
import { requireDeck } from "../deck/store.ts";
import { canvasSize } from "../layout/geometry.ts";
import { PLAYWRIGHT_HELP } from "../export/pdf.ts";

type Page = {
  goto: (url: string, opts: Record<string, unknown>) => Promise<unknown>;
  waitForFunction: (fn: string, arg: unknown, opts: Record<string, unknown>) => Promise<unknown>;
  setViewportSize: (size: { width: number; height: number }) => Promise<void>;
  screenshot: (opts: Record<string, unknown>) => Promise<Uint8Array>;
  close: () => Promise<void>;
};
type Context = { newPage: () => Promise<Page>; addCookies: (cookies: Record<string, unknown>[]) => Promise<void>; close: () => Promise<void> };
type Browser = { newContext: () => Promise<Context>; close: () => Promise<void> };

let browser: Promise<Browser> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

async function launch(): Promise<Browser> {
  let chromium: { launch: (opts: Record<string, unknown>) => Promise<Browser> };
  try {
    ({ chromium } = (await import("playwright")) as unknown as { chromium: typeof chromium });
  } catch {
    throw new Error(PLAYWRIGHT_HELP);
  }
  try {
    return await chromium.launch({ headless: true });
  } catch {
    return await chromium.launch({ headless: true, channel: "chrome" });
  }
}

function getBrowser(): Promise<Browser> {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const b = browser;
    browser = null;
    b?.then((x) => x.close()).catch(() => {});
  }, 120_000);
  if (!browser) browser = launch().catch((e) => {
    browser = null;
    throw e;
  });
  return browser;
}

export async function renderSlidePng(deckId: string, slideNumber: number, origin = `http://localhost:${config.port}`): Promise<Uint8Array> {
  const deck = await requireDeck(deckId);
  if (slideNumber < 1 || slideNumber > deck.slides.length) throw new Error(`Slide ${slideNumber} does not exist`);
  const { w, h } = canvasSize(deck.aspect);
  const context = await (await getBrowser()).newContext();
  const token = currentContext()?.printToken;
  if (token) await context.addCookies([{ name: config.auth.cookieName, value: encodeURIComponent(token), url: origin }]);
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${origin}/print/${encodeURIComponent(deckId)}?slide=${slideNumber}`, { waitUntil: "networkidle", timeout: 45_000 });
    await page.waitForFunction("window.__PRINT_READY__ === true || typeof window.__PRINT_ERROR__ === 'string'", null, { timeout: 45_000 });
    return await page.screenshot({ type: "jpeg", quality: 80, clip: { x: 0, y: 0, width: w, height: h } });
  } finally {
    await context.close().catch(() => {});
  }
}
