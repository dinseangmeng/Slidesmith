export function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, "&");
}

export function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name.replace(":", "\\:")}="([^"]*)"`));
  return m ? decodeEntities(m[1]!) : null;
}

export function block(xml: string, tag: string): string | null {
  const t = tag.replace(":", "\\:");
  const m = xml.match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`));
  return m ? m[1]! : null;
}

export function tags(xml: string, tag: string): string[] {
  const t = tag.replace(":", "\\:");
  return xml.match(new RegExp(`<${t}(?:\\s[^>]*)?/?>`, "g")) ?? [];
}

export function texts(xml: string, tag: string): string[] {
  const t = tag.replace(":", "\\:");
  const out: string[] = [];
  for (const m of xml.matchAll(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, "g"))) {
    out.push(decodeEntities(m[1]!));
  }
  return out;
}

export function parseRels(xml: string | null): Map<string, { target: string; type: string }> {
  const map = new Map<string, { target: string; type: string }>();
  if (!xml) return map;
  for (const t of tags(xml, "Relationship")) {
    const id = attr(t, "Id");
    const target = attr(t, "Target");
    const type = attr(t, "Type") ?? "";
    if (id && target) map.set(id, { target, type });
  }
  return map;
}

export function resolvePartPath(fromPart: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = fromPart.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

export function relsPathFor(part: string): string {
  const parts = part.split("/");
  const file = parts.pop()!;
  return [...parts, "_rels", `${file}.rels`].join("/");
}
