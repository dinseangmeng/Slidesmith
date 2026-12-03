import { describe, expect, test } from "bun:test";
import { brandName, isLogoRequest, logoSlugCandidates } from "../src/ai/logos.ts";
import { buildIconPrompt } from "../src/deck/images.ts";
import { SAMPLE_PROFILE } from "../src/layout/samples.ts";

describe("logo requests", () => {
  test("detects logos and extracts the brand", () => {
    expect(isLogoRequest("Laravel official logo")).toBe(true);
    expect(isLogoRequest("globe with network lines")).toBe(false);
    expect(brandName("PostgreSQL elephant logo")).toBe("PostgreSQL");
    expect(brandName("Vue.js official logo")).toBe("Vue.js");
  });

  test("slug candidates match Simple Icons names", () => {
    expect(logoSlugCandidates("Vue.js official logo")[0]).toBe("vuedotjs");
    expect(logoSlugCandidates("Vue 3 logo")).toContain("vuedotjs");
    expect(logoSlugCandidates("Laravel official logo")).toContain("laravel");
    expect(logoSlugCandidates("Node.js logo")).toContain("nodedotjs");
    expect(logoSlugCandidates("PostgreSQL elephant logo")).toContain("postgresql");
  });

  test("logo prompts ask for the real logo, without the icon-set rules", () => {
    const p = buildIconPrompt(SAMPLE_PROFILE, { icon: "dcm4chee logo" });
    expect(p).toContain("The official logo of dcm4chee");
    expect(p).not.toContain("no logos");
  });
});
