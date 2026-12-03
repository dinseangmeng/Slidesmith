const requested = new Set<string>();

const BUNDLED_FONTS = /^(battambang|koulen|bayon|kantumruy pro|noto sans khmer)$/i;

const SYSTEM_FONTS = /^(arial|helvetica|times new roman|calibri|cambria|segoe ui|tahoma|verdana|georgia|courier new|khmer os.*|khmer ui|leelawadee.*|daunpenh|moolboran|limon.*|sans-serif|serif|system-ui)$/i;

export const KHMER_FALLBACK = `"Kantumruy Pro", "Noto Sans Khmer", sans-serif`;

export function fontStack(primary: string | null | undefined, khmer?: string | null): string {
  const families = [primary, khmer].filter((f): f is string => Boolean(f && f.trim())).map((f) => `"${f.replace(/"/g, "")}"`);
  return [...new Set(families), KHMER_FALLBACK].join(", ");
}

export function loadFonts(families: (string | null | undefined)[]) {
  for (const raw of families) {
    const family = raw?.trim();
    if (!family || requested.has(family.toLowerCase()) || SYSTEM_FONTS.test(family) || BUNDLED_FONTS.test(family)) continue;
    requested.add(family.toLowerCase());
    const name = encodeURIComponent(family).replace(/%20/g, "+");
    appendStylesheet(`https://fonts.googleapis.com/css2?family=${name}:wght@400;700&display=swap`, () =>
      appendStylesheet(`https://fonts.googleapis.com/css2?family=${name}&display=swap`, () => {}),
    );
  }
}

function appendStylesheet(href: string, onFail: () => void) {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.onerror = () => {
    link.remove();
    onFail();
  };
  document.head.appendChild(link);
}
