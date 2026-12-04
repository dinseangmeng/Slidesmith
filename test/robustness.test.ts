import { describe, expect, test } from "bun:test";
import { fetchWithRetry, retryDelayMs } from "../src/ai/openrouter.ts";
import { normalizePlan } from "../src/deck/deckComments.ts";
import { mergeDesign } from "../src/deck/generate.ts";
import { buildSlidePlan } from "../src/export/ops.ts";
import { boxes } from "../src/layout/geometry.ts";
import { SAMPLE_PROFILE, sampleSlide } from "../src/layout/samples.ts";

describe("retries", () => {
  test("retry delay honors Retry-After and caps", () => {
    expect(retryDelayMs(0, "10")).toBeGreaterThanOrEqual(10_000);
    expect(retryDelayMs(10, null)).toBeLessThanOrEqual(60_000);
  });

  test("429 then success", async () => {
    let hits = 0;
    const server = Bun.serve({
      port: 0,
      fetch: () => (++hits < 3 ? new Response("busy", { status: 429, headers: { "Retry-After": "0.01" } }) : Response.json({ ok: true })),
    });
    try {
      const res = await fetchWithRetry(`http://localhost:${server.port}/`, { method: "POST" });
      expect(res.status).toBe(200);
      expect(hits).toBe(3);
    } finally {
      server.stop(true);
    }
  });

  test("gives back the last response when it keeps failing", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response("nope", { status: 400 }) });
    try {
      expect((await fetchWithRetry(`http://localhost:${server.port}/`, {}, 3)).status).toBe(400);
    } finally {
      server.stop(true);
    }
  });
});

describe("background and decoration overrides", () => {
  const profile = { ...SAMPLE_PROFILE, decorFlags: { topBar: true, sideBar: false, bottomBar: false, cornerShape: true } };
  const design = { textPosition: null, textAlign: null, overlay: null, titleColor: null, textColor: null, logo: null, hideStyleLogo: false };

  test("hideDecor removes shapes", () => {
    expect(boxes("bullets", "16:9", profile, sampleSlide("bullets")).decor.length).toBe(2);
    expect(boxes("bullets", "16:9", profile, { ...sampleSlide("bullets"), design: { ...design, hideDecor: true } }).decor.length).toBe(0);
  });

  test("export plan uses background and decoration colors", () => {
    const slide = { ...sampleSlide("bullets"), design: { ...design, background: "white" as const, decorColor: "primary" as const } };
    const plan = buildSlidePlan(slide, profile, "16:9", { imagePath: () => null, logoPath: null });
    expect(plan.background).toBe("#FFFFFF");
    expect(plan.master).toBe("STYLE_IMAGE");
    const shapes = plan.ops.filter((o) => o.kind === "shape");
    expect(shapes.length).toBe(2);
    expect(shapes.every((o) => o.kind === "shape" && o.fill === profile.palette.primary)).toBe(true);
    expect(buildSlidePlan(sampleSlide("bullets"), profile, "16:9", { imagePath: () => null, logoPath: null }).background).toBeNull();
  });

  test("design merge handles background, decoration color and hiding", async () => {
    const merged = await mergeDesign("x", null, { background: "white", decorColor: "primary", decor: "keep", textPosition: "keep" }, new Map(), new Map(), "");
    expect(merged).toMatchObject({ background: "white", decorColor: "primary", hideDecor: false });
    const hidden = await mergeDesign("x", merged, { decor: "hide", background: "default" }, new Map(), new Map(), "");
    expect(hidden).toMatchObject({ background: null, decorColor: "primary", hideDecor: true });
  });

  test("design_all without any change is skipped", () => {
    const issues: string[] = [];
    const plan = normalizePlan({ summary: "", operations: [{ type: "design_all", slide: 0, after: 0, layout: "keep", instruction: "", attachments: [], design: { background: "keep", decor: "keep" }, styleId: "", title: "" }] }, 3, issues);
    expect(plan.operations.length).toBe(0);
    expect(issues.length).toBe(1);
  });
});

describe("page numbers", () => {
  const design = { textPosition: null, textAlign: null, overlay: null, titleColor: null, textColor: null, logo: null, hideStyleLogo: false };

  test("geometry places the number without touching text, on the corner triangle when there is one", async () => {
    const { canvasSize, intersects, TEXT_BOXES } = await import("../src/layout/geometry.ts");
    const { LAYOUT_IDS } = await import("../src/types.ts");
    for (const decorFlags of [null, { topBar: true, sideBar: false, bottomBar: false, cornerShape: true }]) {
      for (const layout of LAYOUT_IDS) {
        for (const pageNumber of ["top-left", "top-right", "bottom-left", "bottom-right"] as const) {
          const g = boxes(layout, "16:9", { ...SAMPLE_PROFILE, decorFlags }, { ...sampleSlide(layout), design: { ...design, pageNumber } });
          const box = g.boxes.pageNumber!;
          expect(box.x >= 0 && box.y >= 0 && box.x + box.w <= canvasSize("16:9").w && box.y + box.h <= 720).toBe(true);
          for (const n of TEXT_BOXES) if (g.boxes[n]) expect(intersects(g.boxes[n]!, box)).toBe(false);
          if (g.boxes.logo) expect(intersects(g.boxes.logo, box)).toBe(false);
          expect(g.pageNumberOnDecor).toBe(Boolean(decorFlags?.cornerShape) && pageNumber === "bottom-right");
        }
      }
    }
  });

  test("export writes the slide number", () => {
    const plan = buildSlidePlan({ ...sampleSlide("bullets"), design: { ...design, pageNumber: "bottom-right" as const } }, SAMPLE_PROFILE, "16:9", { imagePath: () => null, logoPath: null }, 7);
    const op = plan.ops.find((o) => o.kind === "text" && o.key === "pageNumber");
    expect(op?.kind === "text" && op.paragraphs[0]!.runs.map((r) => r.text).join("")).toBe("7");
    expect(buildSlidePlan(sampleSlide("bullets"), SAMPLE_PROFILE, "16:9", { imagePath: () => null, logoPath: null }, 7).ops.some((o) => o.kind === "text" && o.key === "pageNumber")).toBe(false);
  });

  test("design merge sets and clears page numbers", async () => {
    const on = await mergeDesign("x", null, { pageNumber: "bottom-right" }, new Map(), new Map(), "");
    expect(on?.pageNumber).toBe("bottom-right");
    const off = await mergeDesign("x", on, { pageNumber: "none" }, new Map(), new Map(), "");
    expect(off).toBeNull();
  });
});

describe("OpenRouter errors", () => {
  test("402 becomes a plain out-of-credits message", async () => {
    const { CREDITS_URL, describeOpenRouterError, isCreditsError } = await import("../src/ai/openrouter.ts");
    const { PROVIDERS } = await import("../src/ai/providers.ts");
    const { config } = await import("../src/config.ts");
    const label = PROVIDERS[config.openrouter.provider].label;
    const e = describeOpenRouterError(402, JSON.stringify({ error: { message: "Insufficient credits. Add more using https://openrouter.ai/settings/credits", code: 402 } }));
    expect(e.kind).toBe("credits");
    expect(e.message).toStartWith(`Out of ${label} credits.`);
    expect(e.message).not.toContain("Insufficient credits");
    if (config.openrouter.provider === "openrouter") expect(e.message).toContain(CREDITS_URL);
    expect(isCreditsError(e)).toBe(true);
    expect(describeOpenRouterError(401, "{}").kind).toBe("auth");
    expect(describeOpenRouterError(500, JSON.stringify({ error: { message: "boom" } })).message).toBe(`${label} 500: boom`);
  });
});
