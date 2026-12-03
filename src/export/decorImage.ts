import { deflateSync } from "node:zlib";
import { wavePaths, type Box } from "../layout/geometry.ts";
import { crc32 } from "../util/zip.ts";

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

export function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = 6;
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function parseHex(hex: string): [number, number, number] {
  const n = parseInt(hex.replace("#", "").slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function washPng(colorHex: string, opacity: number): Uint8Array {
  const width = 96;
  const height = 54;
  const [r, g, b] = parseHex(colorHex);
  const rgba = new Uint8Array(width * height * 4);
  const aspect = width / height;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const t = (x / (width - 1)) * aspect + y / (height - 1);
      const along = t / (aspect + 1);
      const i = (y * width + x) * 4;
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = Math.round(255 * opacity * along);
    }
  }
  return encodePng(width, height, rgba);
}

export function wavesPng(box: Box, colorHex: string, opacity: number, strokeWidth = 1.5): Uint8Array {
  const width = Math.round(box.w);
  const height = Math.round(box.h);
  const [r, g, b] = parseHex(colorHex);
  const coverage = new Float32Array(width * height);
  const half = strokeWidth / 2;
  for (const path of wavePaths(box)) {
    for (let i = 1; i < path.length; i++) {
      const a = { x: path[i - 1]!.x - box.x, y: path[i - 1]!.y - box.y };
      const c = { x: path[i]!.x - box.x, y: path[i]!.y - box.y };
      const minX = Math.max(0, Math.floor(Math.min(a.x, c.x) - half - 1));
      const maxX = Math.min(width - 1, Math.ceil(Math.max(a.x, c.x) + half + 1));
      const minY = Math.max(0, Math.floor(Math.min(a.y, c.y) - half - 1));
      const maxY = Math.min(height - 1, Math.ceil(Math.max(a.y, c.y) + half + 1));
      const dx = c.x - a.x;
      const dy = c.y - a.y;
      const lengthSquared = dx * dx + dy * dy || 1;
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const t = Math.max(0, Math.min(1, ((x + 0.5 - a.x) * dx + (y + 0.5 - a.y) * dy) / lengthSquared));
          const distance = Math.hypot(x + 0.5 - (a.x + t * dx), y + 0.5 - (a.y + t * dy));
          const value = Math.max(0, Math.min(1, half + 0.5 - distance));
          const index = y * width + x;
          if (value > coverage[index]!) coverage[index] = value;
        }
      }
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < coverage.length; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = Math.round(255 * opacity * coverage[i]!);
  }
  return encodePng(width, height, rgba);
}

export function decorImageData(variant: "wash" | "waves", box: Box, colorHex: string, opacity: number): string {
  const png = variant === "wash" ? washPng(colorHex, opacity) : wavesPng(box, colorHex, opacity);
  return `image/png;base64,${Buffer.from(png).toString("base64")}`;
}
