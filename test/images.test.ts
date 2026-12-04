import { describe, expect, test } from "bun:test";
import { buildImagesBody } from "../src/ai/images.ts";
import { normalizeImageModels, normalizeTextModels } from "../src/ai/models.ts";
import { buildImagePrompt, imageCacheKey, needsImage } from "../src/deck/images.ts";
import { SAMPLE_PROFILE, sampleSlide } from "../src/layout/samples.ts";
import { maskKey, normalizeSettingsPatch } from "../src/settings.ts";
import { imageSize, containBox } from "../src/util/imagesize.ts";

describe("image prompts", () => {
  test("prompt includes style, scene, slot hint, palette and no-text rule", () => {
    const profile = { ...SAMPLE_PROFILE, imagery: { ...SAMPLE_PROFILE.imagery, style: "Soft documentary photography, natural light", avoid: ["cartoons", "stock smiles"] } };
    const prompt = buildImagePrompt(profile, sampleSlide("full-image"));
    expect(prompt).toContain("Soft documentary photography, natural light.");
    expect(prompt).toContain("Community health worker visiting a rural home.");
    expect(prompt).toContain("left third");
    expect(prompt).not.toContain("#");
    expect(prompt).toContain("Color palette: deep blue, bright orange, blue with white tones.");
    expect(prompt).toContain("No text, no letters, no numbers, no logos, no watermarks.");
    expect(prompt).toContain("Avoid: cartoons, stock smiles.");
  });

  test("cache key changes with every input", () => {
    const base = { model: "m", prompt: "p", aspect: "16:9", seed: null, referenceHashes: [] as string[] };
    const k = imageCacheKey(base);
    expect(imageCacheKey({ ...base })).toBe(k);
    expect(imageCacheKey({ ...base, model: "n" })).not.toBe(k);
    expect(imageCacheKey({ ...base, aspect: "1:1" })).not.toBe(k);
    expect(imageCacheKey({ ...base, seed: 4 })).not.toBe(k);
    expect(imageCacheKey({ ...base, referenceHashes: ["abc"] })).not.toBe(k);
  });

  test("needsImage", () => {
    const s = sampleSlide("full-image");
    expect(needsImage(s, false)).toBe(true);
    s.image = { ...s.image!, file: "images/a.png", status: "done" };
    expect(needsImage(s, false)).toBe(false);
    expect(needsImage(s, true)).toBe(true);
    expect(needsImage(sampleSlide("bullets"), true)).toBe(false);
  });
});

describe("image request body", () => {
  const [model] = normalizeImageModels({
    data: [
      {
        id: "x/img",
        name: "Img",
        architecture: { input_modalities: ["text", "image"], output_modalities: ["image"] },
        supported_parameters: { aspect_ratio: { type: "enum", values: ["1:1", "16:9"] }, seed: { type: "boolean" }, input_references: { type: "range", min: 0, max: 1 }, resolution: { type: "enum", values: ["1K", "2K"] } },
      },
    ],
  });

  test("only supported parameters are sent", () => {
    const body = buildImagesBody({ model: "x/img", prompt: "p", aspect: "16:9", seed: 7, references: ["data:a", "data:b"] }, model!);
    expect(body.aspect_ratio).toBe("16:9");
    expect(body.seed).toBe(7);
    expect(body.resolution).toBe("1K");
    expect((body.input_references as unknown[]).length).toBe(1);
    const unsupported = buildImagesBody({ model: "x/img", prompt: "p", aspect: "4:3" }, model!);
    expect(unsupported.aspect_ratio).toBeUndefined();
    const bare = buildImagesBody({ model: "y", prompt: "p", aspect: "4:3", seed: 3, references: ["data:a"] }, { ...model!, supportedParameters: {} });
    expect(bare.seed).toBeUndefined();
    expect(bare.input_references).toBeUndefined();
  });

  test("text model normalizer filters non-text output and flags vision", () => {
    const models = normalizeTextModels({
      data: [
        { id: "a", name: "A", architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] }, context_length: 1000, pricing: { prompt: "0.000001" } },
        { id: "b", architecture: { input_modalities: ["text"], output_modalities: ["image"] } },
        { nonsense: true },
      ],
    });
    expect(models.map((m) => m.id)).toEqual(["a"]);
    expect(models[0]!.acceptsImages).toBe(true);
  });
});

describe("settings", () => {
  test("mask never reveals the key", () => {
    const key = "sk-or-v1-0123456789abcdef0123456789abcdef";
    const masked = maskKey(key)!;
    expect(masked).toBe("sk-or-…cdef");
    expect(masked).not.toContain("0123456789");
    expect(maskKey(null)).toBeNull();
  });

  test("empty key keeps current, bad values are rejected", () => {
    expect(normalizeSettingsPatch({ openrouterApiKey: "" }).patch).toEqual({});
    const { patch, errors } = normalizeSettingsPatch({ textModel: "", imageConcurrency: 99, useExemplarsAsImageReferences: "yes" });
    expect(patch.imageConcurrency).toBe(8);
    expect(errors.length).toBe(2);
  });
});

describe("image size", () => {
  test("reads fixture dimensions", async () => {
    for (const f of ["fixtures/photo.jpg", "fixtures/logo.png"]) {
      const size = imageSize(new Uint8Array(await Bun.file(f).arrayBuffer()));
      expect(size!.width).toBeGreaterThan(0);
      expect(size!.height).toBeGreaterThan(0);
    }
  });
  test("contain fits and aligns", () => {
    expect(containBox({ width: 200, height: 100 }, { x: 0, y: 0, w: 100, h: 100 }, "right")).toEqual({ x: 0, y: 25, w: 100, h: 50 });
    expect(containBox({ width: 100, height: 100 }, { x: 0, y: 0, w: 200, h: 100 }, "right")).toEqual({ x: 100, y: 0, w: 100, h: 100 });
  });
});

describe("card icons", () => {
  test("an svg reference never reaches the vision request", async () => {
    const { iconReferencePaths } = await import("../src/deck/images.ts");
    const { visionReadable } = await import("../src/ai/openrouter.ts");
    expect(visionReadable("/d/images/acbac5bb.svg")).toBe(false);
    expect(visionReadable("/d/images/acbac5bb.SVG")).toBe(false);
    expect(visionReadable("/d/images/494c2f8f.png")).toBe(true);
    expect(iconReferencePaths({ useCurrent: true, currentFile: "/d/images/acbac5bb.svg", logo: false, reference: null })).toEqual([]);
    expect(iconReferencePaths({ useCurrent: false, currentFile: null, logo: false, reference: "/d/images/acbac5bb.svg" })).toEqual([]);
    expect(iconReferencePaths({ useCurrent: false, currentFile: null, logo: false, reference: "/d/images/494c2f8f.png" })).toEqual(["/d/images/494c2f8f.png"]);
  });

  test("svg mode does not chain one icon's svg onto the next", async () => {
    const { iconReferencePaths } = await import("../src/deck/images.ts");
    const first = "/d/images/1f3a.svg";
    expect(iconReferencePaths({ useCurrent: false, currentFile: null, logo: false, reference: first })).toEqual([]);
    const keptPng = iconReferencePaths({ useCurrent: false, currentFile: null, logo: false, reference: "/d/images/1f3a.png" });
    expect(keptPng).toHaveLength(1);
    expect(keptPng[0]!.endsWith(".png")).toBe(true);
  });

  test("a logo request never borrows a sibling icon reference", async () => {
    const { iconReferencePaths } = await import("../src/deck/images.ts");
    expect(iconReferencePaths({ useCurrent: false, currentFile: null, logo: true, reference: "/d/images/b.png" })).toEqual([]);
    expect(iconReferencePaths({ useCurrent: true, currentFile: "/d/images/a.png", logo: true, reference: "/d/images/b.png" })).toEqual(["/d/images/a.png"]);
  });

  test("icon prompt and need check", async () => {
    const { buildIconPrompt, needsCardImage } = await import("../src/deck/images.ts");
    const prompt = buildIconPrompt(SAMPLE_PROFILE, { icon: "globe with network lines" });
    expect(prompt).toContain("Simple flat icon representing: globe with network lines.");
    expect(prompt).toContain("No text");
    expect(prompt).not.toContain("#");
    expect(needsCardImage({ heading: "h", text: "t", icon: "globe" }, false)).toBe(true);
    expect(needsCardImage({ heading: "h", text: "t", icon: null }, true)).toBe(false);
    expect(needsCardImage({ heading: "h", text: "t", icon: "globe", image: { file: "images/a.png", status: "done", error: null, model: null, prompt: "globe" } }, false)).toBe(false);
  });

  test("rewrites keep card images when the icon is unchanged", async () => {
    const { carryCardImages } = await import("../src/deck/schema.ts");
    const prev = sampleSlide("cards");
    prev.cards = [
      { heading: "A", text: "a", icon: "globe", image: { file: "images/g.png", status: "done", error: null, model: null, prompt: "globe" } },
      { heading: "B", text: "b", icon: "link", image: { file: "images/l.png", status: "done", error: null, model: null, prompt: "link" } },
    ];
    const next = sampleSlide("cards");
    next.cards = [
      { heading: "B2", text: "b", icon: "link" },
      { heading: "C", text: "c", icon: "server" },
    ];
    carryCardImages(next, prev);
    expect(next.cards[0]!.image?.file).toBe("images/l.png");
    expect(next.cards[1]!.image).toBeUndefined();
  });

  test("exported cards include their icon image", async () => {
    const { buildSlidePlan } = await import("../src/export/ops.ts");
    const slide = sampleSlide("cards");
    slide.cards = slide.cards.map((c, i) => ({ ...c, icon: "globe", image: { file: `images/${i}.png`, status: "done" as const, error: null, model: null, prompt: "globe" } }));
    const plan = buildSlidePlan(slide, SAMPLE_PROFILE, "16:9", { imagePath: () => null, logoPath: null, deckFile: (rel) => `/d/${rel}` });
    expect(plan.ops.filter((o) => o.kind === "image").map((o) => (o.kind === "image" ? o.file : ""))).toEqual(["/d/images/0.png", "/d/images/1.png", "/d/images/2.png"]);
  });
});
