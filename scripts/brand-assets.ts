import { join } from "node:path";
import { chromium } from "playwright";

const brandDir = join(import.meta.dir, "../web/public/brand");
const svg = await Bun.file(join(brandDir, "icon.svg")).text();
const sizes: { file: string; size: number }[] = [
  { file: "favicon-32.png", size: 32 },
  { file: "apple-touch-icon.png", size: 180 },
  { file: "icon-192.png", size: 192 },
  { file: "icon-512.png", size: 512 },
];

const browser = await chromium.launch({ headless: true }).catch(() => chromium.launch({ headless: true, channel: "chrome" }));
try {
  for (const { file, size } of sizes) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace("<svg ", `<svg width="${size}" height="${size}" `)}</body></html>`);
    await page.screenshot({ path: join(brandDir, file), omitBackground: true });
    await page.close();
  }
} finally {
  await browser.close();
}
console.log("Brand icons written to", brandDir);
