import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import PptxGenJS from "pptxgenjs";
import type { Deck } from "../deck/types.ts";
import type { Aspect } from "../layout/geometry.ts";
import { hasKhmer } from "../layout/text.ts";
import type { StyleProfile } from "../types.ts";
import { containBox, imageSize, type ImageSize } from "../util/imagesize.ts";
import { ZipArchive, writeZip } from "../util/zip.ts";
import { decorImageData } from "./decorImage.ts";
import { isPng, looksLikeSvg, rasterizeSvgs } from "./svgRaster.ts";
import { buildSlidePlan, hex, inches, masterOps, type ChartOp, type SlideOp, type TableOp, type TextOp } from "./ops.ts";

type PptxSlide = ReturnType<PptxGenJS["addSlide"]>;
type Drawable = { addText: PptxSlide["addText"]; addShape: PptxSlide["addShape"]; addImage: PptxSlide["addImage"] };

const sizeCache = new Map<string, ImageSize | null>();

async function sizeOf(path: string): Promise<ImageSize | null> {
  if (sizeCache.has(path)) return sizeCache.get(path)!;
  let size: ImageSize | null = null;
  try {
    const bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
    size = imageSize(bytes);
    if (!size && path.toLowerCase().endsWith(".svg")) size = svgSize(new TextDecoder().decode(bytes));
  } catch {
    size = null;
  }
  sizeCache.set(path, size);
  return size;
}

function svgSize(svg: string): ImageSize | null {
  const vb = svg.match(/viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/);
  if (vb) return { width: Number(vb[1]), height: Number(vb[2]) };
  const w = svg.match(/<svg[^>]*\swidth="([\d.]+)/);
  const h = svg.match(/<svg[^>]*\sheight="([\d.]+)/);
  return w && h ? { width: Number(w[1]), height: Number(h[1]) } : null;
}

function textItems(op: TextOp): PptxGenJS.TextProps[] {
  const items: PptxGenJS.TextProps[] = [];
  op.paragraphs.forEach((p, pi) => {
    const runs = p.runs.length ? p.runs : [{ text: "", fontFace: "" }];
    runs.forEach((r, ri) => {
      const options: PptxGenJS.TextPropsOptions = {};
      if (r.fontFace) options.fontFace = r.fontFace;
      if (r.lang) options.lang = r.lang;
      if (p.bold) options.bold = true;
      if (p.color) options.color = hex(p.color);
      if (p.sizeScale) options.fontSize = Math.round(op.fontSize * p.sizeScale);
      if (ri === 0) {
        if (p.bullet === "bullet") {
          const code = p.bulletGlyph === "dash" ? "2013" : "2022";
          options.bullet = { characterCode: code, indent: Math.max(12, Math.round(op.fontSize * 0.9)) };
        } else if (p.bullet === "number") options.bullet = { type: "number", numberStartAt: p.numberAt ?? 1, indent: Math.max(16, Math.round(op.fontSize * 1.3)) };
        if (p.spaceAfterPt) options.paraSpaceAfter = p.spaceAfterPt;
      }
      if (ri === runs.length - 1 && pi < op.paragraphs.length - 1) options.breakLine = true;
      items.push({ text: r.text, options });
    });
  });
  return items;
}

async function draw(target: Drawable, pptx: PptxGenJS, op: SlideOp, slide: PptxSlide | null) {
  if (op.kind === "shape") {
    const shapeType = { rect: pptx.ShapeType.rect, rtTriangle: pptx.ShapeType.rtTriangle, ellipse: pptx.ShapeType.ellipse, roundRect: pptx.ShapeType.roundRect, line: pptx.ShapeType.line }[op.shape];
    const line = op.line ? { color: hex(op.line.color), width: Math.max(0.25, op.line.width * 0.75), transparency: op.transparency } : { type: "none" as const };
    const fill = op.fill ? { color: hex(op.fill), transparency: op.transparency } : { type: "none" as const };
    target.addShape(shapeType, { ...inches(op.box), fill: op.shape === "line" ? undefined : fill, line, flipH: op.flipH, rectRadius: op.shape === "roundRect" ? 0.15 : undefined });
    return;
  }
  if (op.kind === "decorImage") {
    target.addImage({ data: decorImageData(op.variant, op.box, hex(op.color), op.opacity), ...inches(op.box) });
    return;
  }
  if (op.kind === "image") {
    const size = await sizeOf(op.file);
    const box = inches(op.box);
    if (op.mode === "cover") {
      if (size) target.addImage({ path: op.file, x: box.x, y: box.y, w: size.width / 100, h: size.height / 100, sizing: { type: "cover", w: box.w, h: box.h } });
      else target.addImage({ path: op.file, ...box });
    } else {
      const fitted = size ? containBox(size, op.box, op.align ?? "center") : op.box;
      target.addImage({ path: op.file, ...inches(fitted) });
    }
    return;
  }
  if (op.kind === "text") {
    target.addText(textItems(op), {
      ...inches(op.box),
      fontSize: op.fontSize,
      color: hex(op.color),
      align: op.align,
      valign: op.valign,
      bold: op.bold,
      italic: op.italic,
      margin: 0,
      lineSpacingMultiple: op.lineSpacingMultiple,
      fit: op.shrink ? "shrink" : "none",
      wrap: true,
    });
    return;
  }
  if (!slide) return;
  if (op.kind === "chart") addChart(slide, pptx, op);
  else if (op.kind === "table") addTable(slide, op);
}

function addChart(slide: PptxSlide, pptx: PptxGenJS, op: ChartOp) {
  const type = { bar: pptx.ChartType.bar, line: pptx.ChartType.line, pie: pptx.ChartType.pie, doughnut: pptx.ChartType.doughnut }[op.chart.type];
  const round = op.chart.type === "pie" || op.chart.type === "doughnut";
  const series = round ? op.chart.series.slice(0, 1) : op.chart.series;
  const data = series.map((s) => ({ name: s.name, labels: op.chart.labels, values: s.values }));
  const colors = round ? op.chart.labels.map((_, i) => hex(op.colors[i % op.colors.length]!)) : series.map((_, i) => hex(op.colors[i % op.colors.length]!));
  slide.addChart(type as unknown as PptxGenJS.CHART_NAME, data, {
    ...inches(op.box),
    chartColors: colors,
    showLegend: round || series.length > 1,
    legendPos: "b",
    legendFontFace: op.fontFace,
    legendFontSize: op.fontSize,
    legendColor: hex(op.textColor),
    catAxisLabelColor: hex(op.textColor),
    catAxisLabelFontFace: op.fontFace,
    catAxisLabelFontSize: op.fontSize,
    valAxisLabelColor: hex(op.mutedColor),
    valAxisLabelFontFace: op.fontFace,
    valAxisLabelFontSize: op.fontSize,
    valGridLine: { color: "E3E6EA", size: 0.75 },
    catGridLine: { style: "none" },
    barGapWidthPct: 60,
    lineSize: 3,
    lineDataSymbolSize: 8,
    showPercent: round,
    showValue: false,
    dataLabelColor: "FFFFFF",
    dataLabelFontSize: op.fontSize,
    holeSize: op.chart.type === "doughnut" ? 55 : undefined,
  });
}

function addTable(slide: PptxSlide, op: TableOp) {
  const cell = (text: string, header: boolean, stripe: boolean): PptxGenJS.TableCell => ({
    text,
    options: {
      bold: header,
      color: header ? "FFFFFF" : hex(op.textColor),
      fill: { color: header ? hex(op.headerFill) : stripe ? hex(op.stripeFill) : "FFFFFF" },
      fontFace: hasKhmer(text) ? op.khmerFontFace : op.fontFace,
      lang: hasKhmer(text) ? "km-KH" : undefined,
    },
  });
  const rows: PptxGenJS.TableRow[] = [op.headers.map((h) => cell(h, true, false)), ...op.rows.map((r, i) => op.headers.map((_, ci) => cell(r[ci] ?? "", false, i % 2 === 1)))];
  const box = inches(op.box);
  slide.addTable(rows, {
    x: box.x,
    y: box.y,
    w: box.w,
    fontSize: op.fontSize,
    border: { type: "solid", pt: 0.5, color: "E3E6EA" },
    margin: [0.06, 0.1, 0.06, 0.1],
    valign: "middle",
    autoPage: false,
  });
}

export function fileStem(title: string, date = new Date()): string {
  const slug =
    title
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50) || "deck";
  return `${slug}-${date.toISOString().slice(0, 10)}`;
}

export async function buildPptx(deck: Deck, profile: StyleProfile, paths: { deckDir: string; styleDir: string }): Promise<PptxGenJS> {
  const pptx = new PptxGenJS();
  const aspect: Aspect = deck.aspect;
  pptx.layout = aspect === "4:3" ? "LAYOUT_4x3" : "LAYOUT_WIDE";
  pptx.title = deck.title;
  pptx.company = profile.name;
  pptx.theme = { headFontFace: profile.fonts.heading, bodyFontFace: profile.fonts.body };

  const logoPath = profile.logo.file ? join(paths.styleDir, profile.logo.file) : null;
  const logoExists = logoPath ? await Bun.file(logoPath).exists() : false;
  const masters = masterOps(profile, aspect, logoExists ? logoPath : null);
  const masterObjects = async (ops: SlideOp[]) => {
    const objects: PptxGenJS.SlideMasterProps["objects"] = [];
    for (const op of ops) {
      if (op.kind === "shape") {
        objects.push({ rect: { ...inches(op.box), fill: { color: hex(op.fill ?? "#FFFFFF"), transparency: op.transparency } } });
      } else if (op.kind === "decorImage") {
        objects.push({ image: { data: decorImageData(op.variant, op.box, hex(op.color), op.opacity), ...inches(op.box) } });
      } else if (op.kind === "image") {
        const size = await sizeOf(op.file);
        const fitted = size ? containBox(size, op.box, op.align ?? "center") : op.box;
        objects.push({ image: { path: op.file, ...inches(fitted) } });
      }
    }
    return objects;
  };

  const hasTriangle = masters.style.some((o) => o.kind === "shape" && o.shape === "rtTriangle");
  const onMaster = (o: SlideOp) => (o.kind === "shape" && o.shape === "rect") || o.kind === "decorImage" || (o.kind === "image" && !hasTriangle);
  const perSlide = masters.style.filter((o) => !onMaster(o));
  pptx.defineSlideMaster({
    title: "STYLE",
    background: { color: hex(profile.palette.background) },
    objects: await masterObjects(masters.style.filter(onMaster)),
  });
  pptx.defineSlideMaster({ title: "STYLE_IMAGE", background: { color: hex(profile.palette.background) } });

  for (const [index, s] of deck.slides.entries()) {
    const plan = buildSlidePlan(s, profile, aspect, {
      imagePath: (slide) => (slide.image?.file ? join(paths.deckDir, slide.image.file) : null),
      deckFile: (rel) => join(paths.deckDir, rel),
      logoPath: logoExists ? logoPath : null,
    }, index + 1);
    const slide = pptx.addSlide({ masterName: plan.master });
    if (plan.background) slide.background = { color: hex(plan.background) };
    if (plan.master === "STYLE") for (const op of perSlide) await draw(slide, pptx, op, slide);
    for (const op of plan.ops) {
      if (op.kind === "image" && !(await Bun.file(op.file).exists())) continue;
      await draw(slide, pptx, op, slide);
    }
    if (plan.notes) slide.addNotes(plan.notes);
  }
  return pptx;
}

export function uniqueShapeIds(xml: string): string {
  const seen = new Set<number>();
  const ids = [...xml.matchAll(/<p:cNvPr id="(\d+)"/g)].map((m) => Number(m[1]));
  let next = Math.max(0, ...ids) + 1;
  return xml.replace(/<p:cNvPr id="(\d+)"/g, (whole, raw: string) => {
    const id = Number(raw);
    if (!seen.has(id)) {
      seen.add(id);
      return whole;
    }
    seen.add(next);
    return `<p:cNvPr id="${next++}"`;
  });
}

async function svgFallbacks(original: ZipArchive): Promise<Map<string, Uint8Array>> {
  const broken = original.names().filter((name) => /^ppt\/media\/[^/]+\.png$/.test(name) && !isPng(original.bytes(name)!) && looksLikeSvg(original.bytes(name)!));
  const fixed = new Map<string, Uint8Array>();
  if (!broken.length) return fixed;
  const pngs = await rasterizeSvgs(broken.map((name) => new TextDecoder().decode(original.bytes(name)!)));
  if (pngs) broken.forEach((name, i) => fixed.set(name, pngs[i]!));
  return fixed;
}

export async function pptxBuffer(pptx: PptxGenJS): Promise<Buffer> {
  const original = new ZipArchive(new Uint8Array((await pptx.write({ outputType: "nodebuffer" })) as Buffer));
  const fallbacks = await svgFallbacks(original);
  const files = original.names().map((name) => {
    const data = fallbacks.get(name) ?? original.bytes(name)!;
    if (!/^ppt\/(slides|slideMasters|slideLayouts)\/[^/]+\.xml$/.test(name)) return { name, data };
    const xml = new TextDecoder().decode(data);
    const fixed = uniqueShapeIds(xml);
    return { name, data: fixed === xml ? data : new TextEncoder().encode(fixed) };
  });
  return Buffer.from(writeZip(files));
}

export async function exportPptx(deck: Deck, profile: StyleProfile, paths: { deckDir: string; styleDir: string }): Promise<string> {
  const pptx = await buildPptx(deck, profile, paths);
  const rel = `exports/${fileStem(deck.title)}.pptx`;
  await mkdir(join(paths.deckDir, "exports"), { recursive: true });
  const buffer = await pptxBuffer(pptx);
  await Bun.write(join(paths.deckDir, rel), buffer);
  return rel;
}
