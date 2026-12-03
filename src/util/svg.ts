const DANGEROUS_ELEMENTS = ["script", "foreignObject", "iframe", "object", "embed", "audio", "video", "canvas", "handler", "listener", "animate", "set", "animateMotion", "animateTransform"];

const MAX_SVG_BYTES = 400_000;

export class SvgError extends Error {}

export function extractSvg(text: string): string {
  const start = text.search(/<svg[\s>]/i);
  const end = text.toLowerCase().lastIndexOf("</svg>");
  if (start < 0 || end < start) throw new SvgError("The model did not return an <svg> drawing");
  return text.slice(start, end + "</svg>".length);
}

export function sanitizeSvg(raw: string): string {
  let svg = extractSvg(raw);
  if (svg.length > MAX_SVG_BYTES) throw new SvgError("The SVG drawing is too large");
  svg = svg.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "").replace(/<!(DOCTYPE|ENTITY)[^>]*>/gi, "").replace(/<\?[\s\S]*?\?>/g, "");
  for (const tag of DANGEROUS_ELEMENTS) {
    svg = svg.replace(new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}\\s*>`, "gi"), "").replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi"), "");
  }
  svg = svg.replace(/<image\b[^>]*>/gi, (tag) => (/(?:xlink:)?href\s*=\s*["']\s*data:image\/(png|jpe?g|webp|gif);base64,/i.test(tag) ? tag : ""));
  svg = svg.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  svg = svg.replace(/\s+(?:xlink:)?href\s*=\s*("[^"]*"|'[^']*')/gi, (attr, value: string) => {
    const v = value.slice(1, -1).trim();
    return v.startsWith("#") || /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(v) ? attr : "";
  });
  svg = svg.replace(/url\(\s*(['"]?)(?!#)[^)]*\1\s*\)/gi, "none").replace(/@import[^;]*;?/gi, "").replace(/javascript:/gi, "").replace(/expression\s*\(/gi, "(");
  if (!/\sxmlns\s*=/.test(svg.slice(0, svg.indexOf(">")))) svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  if (!/<(path|rect|circle|ellipse|polygon|polyline|line|g|text|use)\b/i.test(svg)) throw new SvgError("The SVG drawing is empty");
  return svg;
}

export function viewBoxForAspect(aspect: string | undefined): { width: number; height: number } {
  const m = (aspect ?? "").match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
  if (!m) return { width: 1600, height: 900 };
  const w = Number(m[1]);
  const h = Number(m[2]);
  const long = 1600;
  return w >= h ? { width: long, height: Math.round((long * h) / w) } : { width: Math.round((long * w) / h), height: long };
}
