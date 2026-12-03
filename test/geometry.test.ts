import { describe, expect, test } from "bun:test";
import { boxes, canvasSize, deriveDecor, inside, intersects, TEXT_BOXES, typeScale, type Aspect } from "../src/layout/geometry.ts";
import { SAMPLE_PROFILE, sampleSlide } from "../src/layout/samples.ts";
import { splitScriptRuns, hasKhmer } from "../src/layout/text.ts";
import { LAYOUT_IDS, type StyleProfile } from "../src/types.ts";

const aspects: Aspect[] = ["16:9", "4:3"];
const positions: StyleProfile["logo"]["position"][] = ["top-left", "top-right", "bottom-left", "bottom-right", "center", "none"];
const decorVariants = [
  null,
  { topBar: true, sideBar: true, bottomBar: true, cornerShape: true },
  { topBar: false, sideBar: true, bottomBar: false, cornerShape: false },
];
const overlays: StyleProfile["imagery"]["textOverlay"][] = ["none", "dark-scrim", "light-scrim", "side-panel"];

function profileWith(position: StyleProfile["logo"]["position"], decorFlags: StyleProfile["decorFlags"], overlay: StyleProfile["imagery"]["textOverlay"], titleSize: StyleProfile["typography"]["titleSize"]): StyleProfile {
  return {
    ...SAMPLE_PROFILE,
    logo: { present: position !== "none", position, file: null },
    decorFlags,
    imagery: { ...SAMPLE_PROFILE.imagery, textOverlay: overlay },
    typography: { ...SAMPLE_PROFILE.typography, titleSize },
  };
}

describe("geometry", () => {
  for (const aspect of aspects) {
    for (const layout of LAYOUT_IDS) {
      test(`${layout} ${aspect}: boxes inside canvas, no text over logo, no text overlap`, () => {
        const canvas = canvasSize(aspect);
        for (const position of positions) {
          for (const decorFlags of decorVariants) {
            for (const overlay of overlays) {
              for (const titleSize of ["small", "huge"] as const) {
                const g = boxes(layout, aspect, profileWith(position, decorFlags, overlay, titleSize), sampleSlide(layout, aspect));
                const all = [...Object.values(g.boxes), ...g.cards, ...g.decor.map((d) => d.box)];
                for (const b of all) expect(inside(b!, canvas)).toBe(true);
                const text = TEXT_BOXES.map((n) => g.boxes[n]).filter(Boolean).concat(g.cards);
                for (const t of text) expect(t!.h).toBeGreaterThan(0);
                if (g.boxes.logo) for (const t of text) expect(intersects(t!, g.boxes.logo)).toBe(false);
                for (let i = 0; i < text.length; i++) for (let j = i + 1; j < text.length; j++) expect(intersects(text[i]!, text[j]!)).toBe(false);
              }
            }
          }
        }
      });
    }
  }

  test("full-image never shows the logo", () => {
    const g = boxes("full-image", "16:9", SAMPLE_PROFILE, sampleSlide("full-image"));
    expect(g.showLogo).toBe(false);
    expect(g.boxes.image).toEqual({ x: 0, y: 0, w: 1280, h: 720 });
  });

  test("image-left puts text on the right half", () => {
    const g = boxes("image-left", "16:9", SAMPLE_PROFILE, sampleSlide("image-left"));
    expect(g.boxes.image!.x).toBe(0);
    expect(g.boxes.title!.x).toBeGreaterThanOrEqual(640);
  });

  test("center alignment applies to titles", () => {
    const p = { ...SAMPLE_PROFILE, typography: { ...SAMPLE_PROFILE.typography, alignment: "center" as const } };
    expect(boxes("bullets", "16:9", p, sampleSlide("bullets")).align.title).toBe("center");
    const mixed = { ...SAMPLE_PROFILE, typography: { ...SAMPLE_PROFILE.typography, alignment: "mixed" as const } };
    expect(boxes("title", "16:9", mixed, sampleSlide("title")).align.title).toBe("center");
    expect(boxes("bullets", "16:9", mixed, sampleSlide("bullets")).align.title).toBe("left");
  });

  test("type scale follows title size", () => {
    expect(typeScale({ typography: { ...SAMPLE_PROFILE.typography, titleSize: "huge" } }).title).toBeGreaterThan(typeScale({ typography: { ...SAMPLE_PROFILE.typography, titleSize: "small" } }).title);
  });
});

describe("deriveDecor", () => {
  test("keyword rules", () => {
    const flags = deriveDecor({ decoration: { background: "white", shapes: "thin blue bar at the top, triangles in the corners", accents: "left vertical stripe" } });
    expect(flags).toEqual({ topBar: true, sideBar: true, bottomBar: false, cornerShape: true, wash: false, waves: false });
  });
  test("manual override wins", () => {
    const flags = deriveDecor({ decoration: { background: "", shapes: "top bar", accents: "" }, decorFlags: { topBar: false, sideBar: false, bottomBar: true, cornerShape: false } });
    expect(flags.topBar).toBe(false);
    expect(flags.bottomBar).toBe(true);
  });
  test("plain description has no decor", () => {
    expect(deriveDecor({ decoration: { background: "plain white", shapes: "none", accents: "bold titles" } })).toEqual({ topBar: false, sideBar: false, bottomBar: false, cornerShape: false, wash: false, waves: false });
  });
  test("a header bar on tables is not a top bar and outlined triangles are not a solid corner", () => {
    const flags = deriveDecor({ decoration: { background: "very light blue field with soft gradient and wave lines", shapes: "thin blue outlined triangles in two corners", accents: "solid blue header bar on tables" } });
    expect(flags.topBar).toBe(false);
    expect(flags.cornerShape).toBe(false);
    expect(flags.wash).toBe(true);
    expect(flags.waves).toBe(true);
  });
});

describe("script runs", () => {
  test("splits mixed Khmer and Latin", () => {
    const runs = splitScriptRuns("ប្រព័ន្ធគ្រប់គ្រង · Management system");
    expect(runs.length).toBe(2);
    expect(runs[0]!.khmer).toBe(true);
    expect(runs[1]!.text).toBe("Management system");
    expect(runs.map((r) => r.text).join("")).toBe("ប្រព័ន្ធគ្រប់គ្រង · Management system");
  });
  test("detects Khmer", () => {
    expect(hasKhmer("hello")).toBe(false);
    expect(hasKhmer("សួស្តី")).toBe(true);
  });
});

describe("sub-boxes", () => {
  test("card inner boxes stay inside the card", async () => {
    const { cardInnerBoxes } = await import("../src/layout/geometry.ts");
    for (const aspect of aspects) {
      const g = boxes("cards", aspect, SAMPLE_PROFILE, sampleSlide("cards", aspect));
      for (const card of g.cards) {
        const inner = cardInnerBoxes(card, g.basePt);
        for (const b of [inner.heading, inner.text]) {
          expect(b.x >= card.x && b.y >= card.y && b.x + b.w <= card.x + card.w && b.y + b.h <= card.y + card.h).toBe(true);
        }
      }
    }
  });
  test("timeline items stay inside the timeline area", async () => {
    const { timelineBoxes } = await import("../src/layout/geometry.ts");
    for (const aspect of aspects) {
      const g = boxes("timeline", aspect, SAMPLE_PROFILE, sampleSlide("timeline", aspect));
      const area = g.boxes.timeline!;
      for (const n of [3, 6]) {
        const t = timelineBoxes(area, n, g.basePt);
        for (const it of t.items) for (const b of [it.label, it.text, it.dot]) expect(b.y >= area.y && b.y + b.h <= area.y + area.h + 1 && b.x >= area.x - 1 && b.x + b.w <= area.x + area.w + 1).toBe(true);
      }
    }
  });
});

describe("slide design overrides", () => {
  const design = (d: Partial<import("../src/deck/types.ts").SlideDesign>) => ({ textPosition: null, textAlign: null, overlay: null, titleColor: null, textColor: null, logo: null, hideStyleLogo: false, ...d });
  const imageSlide = (layout: "title" | "full-image" | "closing" | "section") => {
    const s = sampleSlide(layout);
    s.image = { prompt: "x", slot: "full-bg", aspect: "16:9", status: "done", file: "images/a.png", seed: null, model: null, error: null, history: [] };
    return s;
  };

  test("text position right moves text to the right part", () => {
    const g = boxes("title", "16:9", SAMPLE_PROFILE, { ...imageSlide("title"), design: design({ textPosition: "right", textAlign: "right" }) });
    expect(g.boxes.title!.x).toBeGreaterThan(1280 * 0.35);
    expect(g.align.title).toBe("right");
  });

  test("overlay none removes the scrim, side panel can sit on the right", () => {
    const none = boxes("title", "16:9", SAMPLE_PROFILE, { ...imageSlide("title"), design: design({ overlay: "none" }) });
    expect(none.boxes.scrim).toBeUndefined();
    expect(none.tone).toBe("default");
    const panel = boxes("full-image", "16:9", SAMPLE_PROFILE, { ...imageSlide("full-image"), design: design({ overlay: "side-panel", textPosition: "right" }) });
    expect(panel.boxes.panel!.x).toBeGreaterThan(600);
    expect(panel.boxes.title!.x).toBeGreaterThanOrEqual(panel.boxes.panel!.x);
  });

  test("extra logo never overlaps text or the style logo, in every corner and layout", () => {
    for (const layout of LAYOUT_IDS) {
      for (const position of ["top-left", "top-right", "bottom-left", "bottom-right"] as const) {
        for (const textPosition of ["left", "center", "right", null] as const) {
          const g = boxes(layout, "16:9", SAMPLE_PROFILE, { ...sampleSlide(layout), design: design({ logo: { file: "images/logo.png", position }, textPosition }) });
          expect(g.boxes.logo2).toBeDefined();
          expect(inside(g.boxes.logo2!, canvasSize("16:9"))).toBe(true);
          if (g.boxes.logo) expect(intersects(g.boxes.logo2!, g.boxes.logo)).toBe(false);
          for (const n of TEXT_BOXES) if (g.boxes[n]) expect(intersects(g.boxes[n]!, g.boxes.logo2!)).toBe(false);
        }
      }
    }
  });

  test("hide style logo", () => {
    expect(boxes("bullets", "16:9", SAMPLE_PROFILE, { ...sampleSlide("bullets"), design: design({ hideStyleLogo: true }) }).boxes.logo).toBeUndefined();
  });
});

describe("card images", () => {
  test("image sits above heading and text inside the card", async () => {
    const { cardInnerBoxes } = await import("../src/layout/geometry.ts");
    for (const aspect of aspects) {
      for (const n of [2, 3, 4]) {
        const slide = sampleSlide("cards", aspect);
        slide.cards = Array.from({ length: n }, (_, i) => ({ heading: `H${i}`, text: "t", icon: "globe" }));
        const g = boxes("cards", aspect, SAMPLE_PROFILE, slide);
        for (const card of g.cards) {
          const inner = cardInnerBoxes(card, g.basePt, true);
          expect(inner.image).not.toBeNull();
          expect(inner.image!.y + inner.image!.h).toBeLessThanOrEqual(inner.heading.y);
          expect(inner.heading.y + inner.heading.h).toBeLessThanOrEqual(inner.text.y);
          for (const b of [inner.image!, inner.heading, inner.text]) expect(b.x >= card.x && b.y >= card.y && b.x + b.w <= card.x + card.w && b.y + b.h <= card.y + card.h).toBe(true);
          expect(inner.text.h).toBeGreaterThan(40);
        }
      }
    }
  });
});

describe("card grid", () => {
  test("2 to 12 cards fit as a grid without overlap, with and without icons", async () => {
    const { cardInnerBoxes } = await import("../src/layout/geometry.ts");
    for (const aspect of aspects) {
      for (let n = 2; n <= 12; n++) {
        const slide = sampleSlide("cards", aspect);
        slide.cards = Array.from({ length: n }, (_, i) => ({ heading: `H${i}`, text: "text", icon: "globe" }));
        const g = boxes("cards", aspect, SAMPLE_PROFILE, slide);
        expect(g.cards.length).toBe(n);
        for (let i = 0; i < n; i++) {
          expect(inside(g.cards[i]!, canvasSize(aspect))).toBe(true);
          for (let j = i + 1; j < n; j++) expect(intersects(g.cards[i]!, g.cards[j]!)).toBe(false);
          expect(intersects(g.cards[i]!, g.boxes.title!)).toBe(false);
          for (const withImage of [true, false]) {
            const inner = cardInnerBoxes(g.cards[i]!, g.basePt, withImage);
            const parts = [inner.heading, inner.text, ...(inner.image ? [inner.image] : [])];
            for (const b of parts) expect(b.x >= g.cards[i]!.x - 0.5 && b.y >= g.cards[i]!.y - 0.5 && b.x + b.w <= g.cards[i]!.x + g.cards[i]!.w + 0.5 && b.y + b.h <= g.cards[i]!.y + g.cards[i]!.h + 0.5).toBe(true);
            if (inner.image) {
              expect(intersects(inner.image, inner.heading)).toBe(false);
              expect(intersects(inner.image, inner.text)).toBe(false);
            }
            expect(intersects(inner.heading, inner.text)).toBe(false);
            expect(inner.text.h).toBeGreaterThan(20);
          }
        }
      }
    }
  });

  test("5 cards: 3 on top, 2 centered below", () => {
    const slide = sampleSlide("cards");
    slide.cards = Array.from({ length: 5 }, (_, i) => ({ heading: `H${i}`, text: "t", icon: null }));
    const g = boxes("cards", "16:9", SAMPLE_PROFILE, slide);
    expect(new Set(g.cards.map((c) => c.y)).size).toBe(2);
    const second = g.cards.slice(3);
    const leftGap = second[0]!.x - g.cards[0]!.x;
    const rightGap = g.cards[2]!.x + g.cards[2]!.w - (second[1]!.x + second[1]!.w);
    expect(Math.abs(leftGap - rightGap)).toBeLessThan(2);
  });
});

describe("size overrides", () => {
  const plain = { textPosition: null, textAlign: null, overlay: null, titleColor: null, textColor: null, logo: null, hideStyleLogo: false };

  test("font scale changes base sizes per element", () => {
    const normal = boxes("cards", "16:9", SAMPLE_PROFILE, sampleSlide("cards"));
    const scaled = boxes("cards", "16:9", SAMPLE_PROFILE, { ...sampleSlide("cards"), design: { ...plain, fontScale: { title: 1.5, cards: 0.8 } } });
    expect(scaled.basePt.title).toBe(Math.round(normal.basePt.title! * 1.5));
    expect(scaled.basePt.card).toBe(Math.round(normal.basePt.card! * 0.8));
    expect(scaled.basePt.cardHeading).toBe(normal.basePt.cardHeading);
  });

  test("card columns and height", () => {
    const slide = { ...sampleSlide("cards"), cards: Array.from({ length: 6 }, (_, i) => ({ heading: `H${i}`, text: "t", icon: null })) };
    const two = boxes("cards", "16:9", SAMPLE_PROFILE, { ...slide, design: { ...plain, cardColumns: 2, cardHeight: 120 } });
    expect(new Set(two.cards.map((c) => c.x)).size).toBe(2);
    expect(new Set(two.cards.map((c) => c.y)).size).toBe(3);
    expect(two.cards.every((c) => c.h === 120)).toBe(true);
  });

  test("box overrides replace elements and single cards, clamped to the canvas", () => {
    const g = boxes("cards", "16:9", SAMPLE_PROFILE, { ...sampleSlide("cards"), design: { ...plain, boxes: { title: { x: 100, y: 40, w: 600, h: 90 }, card1: { x: 1200, y: 600, w: 300, h: 300 } } } });
    expect(g.boxes.title).toEqual({ x: 100, y: 40, w: 600, h: 90 });
    expect(g.cards[1]).toEqual({ x: 980, y: 420, w: 300, h: 300 });
  });
});
