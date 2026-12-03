import { describe, expect, test } from "bun:test";
import { normalizeElements, normalizeHidden, normalizeStoredDeck } from "../src/deck/schema.ts";
import { buildSlidePlan } from "../src/export/ops.ts";
import { boxes } from "../src/layout/geometry.ts";
import { SAMPLE_PROFILE, sampleSlide } from "../src/layout/samples.ts";

const plain = { textPosition: null, textAlign: null, overlay: null, titleColor: null, textColor: null, logo: null, hideStyleLogo: false };

describe("free elements", () => {
  test("normalizer fills defaults, clamps values and drops broken items", () => {
    const els = normalizeElements([
      { kind: "text", text: "Confidential", x: 1000, y: 680, w: 240, h: 30, fontSize: 999, color: "#abc" },
      { kind: "image" },
      { kind: "image", file: "images/a.png", fit: "cover" },
      { kind: "shape", shape: "ellipse", fill: "accent", opacity: 7 },
      { id: "dup", kind: "shape" },
      { id: "dup", kind: "shape" },
      "nope",
    ]);
    expect(els.length).toBe(5);
    expect(els[0]).toMatchObject({ kind: "text", fontSize: 200, color: "#AABBCC", align: "left" });
    expect(els[1]).toMatchObject({ kind: "image", file: "images/a.png", fit: "cover" });
    expect(els[2]).toMatchObject({ shape: "ellipse", fill: "accent", opacity: 1 });
    expect(new Set(els.map((e) => e.id)).size).toBe(5);
  });

  test("stored decks keep elements and hidden parts", () => {
    const deck = normalizeStoredDeck({ id: "d", slides: [{ ...sampleSlide("bullets"), elements: [{ kind: "text", text: "Hi" }], design: { ...plain, hidden: ["title", "bogus"] } }] });
    expect(deck.slides[0]!.elements![0]!.text).toBe("Hi");
    expect(deck.slides[0]!.design!.hidden).toEqual(["title"]);
    expect(normalizeHidden(["logo", "../x"])).toBeNull();
  });

  test("hidden layout parts disappear without moving the rest", () => {
    const normal = boxes("bullets", "16:9", SAMPLE_PROFILE, sampleSlide("bullets"));
    const g = boxes("bullets", "16:9", SAMPLE_PROFILE, { ...sampleSlide("bullets"), design: { ...plain, hidden: ["title"] } });
    expect(g.boxes.title).toBeUndefined();
    expect(g.boxes.bullets).toEqual(normal.boxes.bullets);
    const plan = buildSlidePlan({ ...sampleSlide("bullets"), design: { ...plain, hidden: ["title"] } }, SAMPLE_PROFILE, "16:9", { imagePath: () => null, logoPath: null });
    expect(plan.ops.some((o) => o.kind === "text" && o.key === "title")).toBe(false);
  });

  test("export draws text, shapes, lines and images in order", () => {
    const slide = {
      ...sampleSlide("bullets"),
      elements: normalizeElements([
        { id: "s", kind: "shape", shape: "rounded", fill: "accent", x: 10, y: 10, w: 100, h: 50, opacity: 0.5 },
        { id: "l", kind: "shape", shape: "line", stroke: "primary", strokeWidth: 3, x: 10, y: 100, w: 200, h: 3 },
        { id: "t", kind: "text", text: "Confidential", fill: "surface", x: 1000, y: 680, w: 240, h: 30, color: "mutedText" },
        { id: "i", kind: "image", file: "images/x.png", x: 50, y: 50, w: 100, h: 100 },
      ]),
    };
    const plan = buildSlidePlan(slide, SAMPLE_PROFILE, "16:9", { imagePath: () => null, logoPath: null, deckFile: (r) => `/d/${r}` });
    const shape = plan.ops.find((o) => o.kind === "shape" && o.shape === "roundRect");
    expect(shape?.kind === "shape" && shape.transparency).toBe(50);
    const line = plan.ops.find((o) => o.kind === "shape" && o.shape === "line");
    expect(line?.kind === "shape" && line.line).toEqual({ color: SAMPLE_PROFILE.palette.primary, width: 3 });
    const text = plan.ops.find((o) => o.kind === "text" && o.key === "el:t");
    expect(text?.kind === "text" && text.color).toBe(SAMPLE_PROFILE.palette.mutedText);
    expect(plan.ops.some((o) => o.kind === "image" && o.file === "/d/images/x.png")).toBe(true);
  });
});

describe("AI element changes", () => {
  test("replace keeps listed elements, edits them, adds new ones and drops the rest", async () => {
    const { mergeElements } = await import("../src/deck/generate.ts");
    const current = normalizeElements([
      { id: "keep", kind: "text", text: "Footer", x: 10, y: 680, w: 200, h: 30, fontSize: 12, color: "mutedText" },
      { id: "gone", kind: "shape", shape: "rect" },
    ]);
    const next = await mergeElements("x", current, {
      mode: "replace",
      items: [
        { id: "keep", kind: "text", text: "Footer v2", x: 10, y: 680, w: 200, h: 30, fontSize: 0, color: "", bold: false, align: "left", shape: "rect", fill: "", stroke: "", strokeWidth: 0, opacity: 0, attachment: "" },
        { id: "", kind: "shape", text: "", x: 100, y: 100, w: 50, h: 50, fontSize: 0, color: "", bold: false, align: "left", shape: "ellipse", fill: "accent", stroke: "", strokeWidth: 0, opacity: 0, attachment: "" },
      ],
    }, new Map(), new Map(), "");
    expect(next.length).toBe(2);
    expect(next[0]).toMatchObject({ id: "keep", text: "Footer v2", fontSize: 12, color: "mutedText", opacity: 1 });
    expect(next[1]).toMatchObject({ kind: "shape", shape: "ellipse", fill: "accent" });
    expect(next[1]!.id).not.toBe("");
    expect(await mergeElements("x", current, { mode: "keep", items: [] }, new Map(), new Map(), "")).toBe(current);
  });

  test("plan accepts element steps with slide lists", async () => {
    const { normalizePlan } = await import("../src/deck/deckComments.ts");
    const base = { slide: 0, after: 0, layout: "keep", instruction: "", attachments: [], design: {}, styleId: "", title: "", slides: [], element: null, target: "" };
    const issues: string[] = [];
    const plan = normalizePlan({ summary: "", operations: [
      { ...base, type: "add_element", slides: [2, 3, 99], element: { kind: "text", text: "Confidential" } },
      { ...base, type: "hide_part", slides: [1], target: "subtitle" },
      { ...base, type: "remove_element", target: "" },
      { ...base, type: "add_element" },
    ] }, 5, issues);
    expect(plan.operations.map((o) => o.type)).toEqual(["add_element", "hide_part"]);
    expect(plan.operations[0]!.slides).toEqual([2, 3]);
    expect(issues.length).toBe(2);
  });
});

describe("element layers and bounds", () => {
  test("elements are kept inside the slide", () => {
    const [el] = normalizeElements([{ kind: "text", text: "Footer", x: 40, y: 710, w: 300, h: 30 }]);
    expect(el!.y + el!.h).toBeLessThanOrEqual(720);
  });

  test("behind elements are exported before the layout text, front ones after", () => {
    const slide = {
      ...sampleSlide("bullets"),
      elements: normalizeElements([
        { id: "bg", kind: "shape", shape: "rounded", fill: "surface", behind: true, x: 40, y: 200, w: 600, h: 400 },
        { id: "fg", kind: "text", text: "Top", x: 40, y: 650, w: 200, h: 40 },
      ]),
    };
    const plan = buildSlidePlan(slide, SAMPLE_PROFILE, "16:9", { imagePath: () => null, logoPath: null });
    const bg = plan.ops.findIndex((o) => o.kind === "shape" && o.shape === "roundRect");
    const bullets = plan.ops.findIndex((o) => o.kind === "text" && o.key === "bullets");
    const fg = plan.ops.findIndex((o) => o.kind === "text" && o.key === "el:fg");
    expect(bg).toBeLessThan(bullets);
    expect(fg).toBeGreaterThan(bullets);
  });
});
