import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { currentContext } from "../auth/context.ts";
import { config } from "../config.ts";
import type { Deck } from "../deck/types.ts";
import { canvasSize } from "../layout/geometry.ts";
import { fileStem } from "./pptx.ts";

type Context = { newPage: () => Promise<Page>; addCookies: (cookies: Record<string, unknown>[]) => Promise<void> };
type Browser = { newContext: () => Promise<Context>; close: () => Promise<void> };
type Page = {
  goto: (url: string, opts: Record<string, unknown>) => Promise<unknown>;
  waitForFunction: (fn: string, arg: unknown, opts: Record<string, unknown>) => Promise<unknown>;
  pdf: (opts: Record<string, unknown>) => Promise<Uint8Array>;
  setViewportSize: (size: { width: number; height: number }) => Promise<void>;
  evaluate: (fn: string) => Promise<unknown>;
};

export const PLAYWRIGHT_HELP = "PDF export needs Playwright with Chromium. Run `bunx playwright install chromium` (or install Google Chrome), then try again.";

export async function launch(): Promise<Browser> {
  let chromium: { launch: (opts: Record<string, unknown>) => Promise<Browser> };
  try {
    ({ chromium } = (await import("playwright")) as unknown as { chromium: typeof chromium });
  } catch {
    throw new Error(PLAYWRIGHT_HELP);
  }
  try {
    return await chromium.launch({ headless: true });
  } catch (first) {
    try {
      return await chromium.launch({ headless: true, channel: "chrome" });
    } catch {
      throw new Error(`${PLAYWRIGHT_HELP} (${(first as Error).message.split("\n")[0]})`);
    }
  }
}

export async function exportPdf(deck: Deck, deckDir: string, origin: string): Promise<string> {
  const { w, h } = canvasSize(deck.aspect);
  const browser = await launch();
  try {
    const context = await browser.newContext();
    const token = currentContext()?.printToken;
    if (token) await context.addCookies([{ name: config.auth.cookieName, value: encodeURIComponent(token), url: origin }]);
    const page = await context.newPage();
    await page.setViewportSize({ width: w, height: h });
    const url = `${origin.replace(/\/$/, "")}/print/${encodeURIComponent(deck.id)}`;
    try {
      await page.goto(url, { waitUntil: "networkidle", timeout: 60_000 });
    } catch (e) {
      throw new Error(`Could not open ${url}. Is the Slidesmith server running with the built frontend (bun run build:web)? ${(e as Error).message.split("\n")[0]}`);
    }
    await page.waitForFunction("window.__PRINT_READY__ === true || typeof window.__PRINT_ERROR__ === 'string'", null, { timeout: 60_000 });
    const error = await page.evaluate("window.__PRINT_ERROR__ || null");
    if (typeof error === "string") throw new Error(`Print page failed: ${error}`);
    const pdf = await page.pdf({ width: `${w}px`, height: `${h}px`, printBackground: true, margin: { top: "0", right: "0", bottom: "0", left: "0" }, preferCSSPageSize: true });
    const rel = `exports/${fileStem(deck.title)}.pdf`;
    await mkdir(join(deckDir, "exports"), { recursive: true });
    await Bun.write(join(deckDir, rel), pdf);
    return rel;
  } finally {
    await browser.close().catch(() => {});
  }
}
