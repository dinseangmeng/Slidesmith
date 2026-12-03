type RasterPage = {
  setViewportSize: (size: { width: number; height: number }) => Promise<void>;
  setContent: (html: string, opts?: Record<string, unknown>) => Promise<void>;
  screenshot: (opts: Record<string, unknown>) => Promise<Uint8Array>;
};
type RasterBrowser = { newContext: () => Promise<{ newPage: () => Promise<RasterPage> }>; close: () => Promise<void> };

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];
const MAX_EDGE = 1600;

export function isPng(bytes: Uint8Array): boolean {
  return PNG_SIGNATURE.every((b, i) => bytes[i] === b);
}

export function looksLikeSvg(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.slice(0, 512)).trimStart();
  return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
}

export function rasterSize(svg: string): { width: number; height: number } {
  const vb = svg.match(/viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/);
  const w = vb ? Number(vb[1]) : Number(svg.match(/<svg[^>]*\swidth=["']([\d.]+)/)?.[1] ?? 1024);
  const h = vb ? Number(vb[2]) : Number(svg.match(/<svg[^>]*\sheight=["']([\d.]+)/)?.[1] ?? 1024);
  const safeW = w > 0 ? w : 1024;
  const safeH = h > 0 ? h : 1024;
  const scale = MAX_EDGE / Math.max(safeW, safeH);
  return { width: Math.max(1, Math.round(safeW * scale)), height: Math.max(1, Math.round(safeH * scale)) };
}

export async function rasterizeSvgs(svgs: string[]): Promise<Uint8Array[] | null> {
  if (!svgs.length) return [];
  const { launch } = await import("./pdf.ts");
  let browser: RasterBrowser;
  try {
    browser = (await launch()) as unknown as RasterBrowser;
  } catch (e) {
    console.warn(`[export] SVG images keep no PNG fallback: ${(e as Error).message}`);
    return null;
  }
  try {
    const page = await (await browser.newContext()).newPage();
    const out: Uint8Array[] = [];
    for (const svg of svgs) {
      const size = rasterSize(svg);
      await page.setViewportSize(size);
      const encoded = Buffer.from(svg).toString("base64");
      await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent"><img src="data:image/svg+xml;base64,${encoded}" style="display:block;width:${size.width}px;height:${size.height}px"></body></html>`, { waitUntil: "load" });
      out.push(new Uint8Array(await page.screenshot({ type: "png", omitBackground: true, clip: { x: 0, y: 0, ...size } })));
    }
    return out;
  } finally {
    await browser.close().catch(() => {});
  }
}
