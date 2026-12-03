const ALIASES: Record<string, string> = {
  vue: "vuedotjs",
  vue3: "vuedotjs",
  vuejs: "vuedotjs",
  node: "nodedotjs",
  nodejs: "nodedotjs",
  nextjs: "nextdotjs",
  nuxt: "nuxtdotjs",
  nuxtjs: "nuxtdotjs",
  react: "react",
  postgres: "postgresql",
  mongo: "mongodb",
  k8s: "kubernetes",
  aws: "amazonwebservices",
  gcp: "googlecloud",
  ts: "typescript",
  js: "javascript",
};

const NOISE = /\b(official|original|brand|logo|logos|logotype|icon|symbol|mark|wordmark|emblem|the|of|with|in|its|colors?|colou?rs?|full|color|elephant|framework)\b/gi;

export function isLogoRequest(icon: string | null | undefined): boolean {
  return Boolean(icon && /\b(logo|logotype|wordmark|brand mark)\b/i.test(icon));
}

export function brandName(icon: string): string {
  return icon.replace(NOISE, " ").replace(/\s+/g, " ").trim();
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/\+/g, "plus")
    .replace(/\./g, "dot")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]/g, "");
}

export function logoSlugCandidates(icon: string): string[] {
  const words = brandName(icon).split(" ").filter(Boolean);
  const out: string[] = [];
  for (let n = words.length; n >= 1; n--) {
    const phrase = words.slice(0, n).join(" ");
    const slug = slugify(phrase);
    const plain = slugify(phrase.replace(/\./g, ""));
    for (const s of [ALIASES[plain] ?? "", ALIASES[slug] ?? "", slug, plain.replace(/js$/, "dotjs"), plain]) if (s && !out.includes(s)) out.push(s);
    const noVersion = phrase.replace(/\s*v?\d+(\.\d+)*$/i, "");
    if (noVersion !== phrase) for (const s of [ALIASES[slugify(noVersion.replace(/\./g, ""))] ?? "", slugify(noVersion)]) if (s && !out.includes(s)) out.push(s);
  }
  return out.slice(0, 8);
}

const cache = new Map<string, string | null>();

export async function fetchOfficialLogo(icon: string): Promise<{ svg: string; slug: string } | null> {
  for (const slug of logoSlugCandidates(icon)) {
    if (!cache.has(slug)) {
      try {
        const res = await fetch(`https://cdn.simpleicons.org/${slug}`, { signal: AbortSignal.timeout(8000) });
        const text = res.ok ? await res.text() : "";
        cache.set(slug, text.trim().startsWith("<svg") ? text : null);
      } catch {
        return null;
      }
    }
    const svg = cache.get(slug);
    if (svg) return { svg, slug };
  }
  return null;
}
