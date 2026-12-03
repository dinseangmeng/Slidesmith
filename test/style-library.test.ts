import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db } from "../src/db/client.ts";
import { deleteStyle } from "../src/store.ts";
import { setStarterStylesEnabled } from "../src/style/library.ts";
import { DEFAULT_PRESET_ID, STYLE_PRESETS } from "../src/style/presets.ts";
import { validateProfile } from "../src/style/schema.ts";
import type { StyleMeta } from "../src/types.ts";
import { call, hasTestDatabase, prepareDatabase, resetDatabase, shutdownDatabase, signUpClient } from "./support/db.ts";

describe("style presets", () => {
  test("every preset is a valid profile with a unique id", () => {
    expect(new Set(STYLE_PRESETS.map((p) => p.id)).size).toBe(STYLE_PRESETS.length);
    expect(STYLE_PRESETS.some((p) => p.id === DEFAULT_PRESET_ID)).toBe(true);
    for (const preset of STYLE_PRESETS) {
      const { profile } = validateProfile(preset.profile);
      expect(profile, preset.id).not.toBeNull();
      expect(profile!.palette).toEqual(preset.profile.palette);
    }
  });
});

describe.skipIf(!hasTestDatabase)("style library", () => {
  const created: string[] = [];
  beforeAll(prepareDatabase);
  beforeEach(resetDatabase);
  afterEach(async () => {
    setStarterStylesEnabled(false);
    for (const id of created.splice(0)) await deleteStyle(id).catch(() => {});
  });
  afterAll(shutdownDatabase);

  const styles = async (cookie: string) => (await (await call("GET", "/api/styles", { cookie })).json()) as StyleMeta[];

  test("a new account starts with the default style from the library", async () => {
    setStarterStylesEnabled(true);
    const user = await signUpClient("starter@example.com");
    const list = await styles(user.cookie);
    created.push(...list.map((s) => s.id));
    expect(list.length).toBe(1);
    expect(list[0]!.preset).toBe(DEFAULT_PRESET_ID);
    expect(list[0]!.status).toBe("analyzed");
  });

  test("the library lists the presets and importing one adds it to the workspace only", async () => {
    const a = await signUpClient("lib-a@example.com");
    const b = await signUpClient("lib-b@example.com");
    const library = (await (await call("GET", "/api/styles/library", { cookie: a.cookie })).json()) as { id: string; profile: { palette: unknown } }[];
    expect(library.map((p) => p.id)).toEqual(STYLE_PRESETS.map((p) => p.id));
    const res = await call("POST", "/api/styles/library/midnight", { cookie: a.cookie });
    expect(res.status).toBe(201);
    const meta = (await res.json()) as StyleMeta;
    created.push(meta.id);
    expect(meta.preset).toBe("midnight");
    expect((await styles(a.cookie)).map((s) => s.id)).toEqual([meta.id]);
    expect(await styles(b.cookie)).toEqual([]);
    expect((await call("GET", `/api/styles/${meta.id}`, { cookie: b.cookie })).status).toBe(404);
    expect((await call("POST", "/api/styles/library/no-such-style", { cookie: a.cookie })).status).toBe(404);
    const analyze = await call("POST", `/api/styles/${meta.id}/analyze`, { cookie: a.cookie, body: { ai: false } });
    expect(analyze.status).toBe(400);
  });

  test("library styles do not use up the plan's brand style limit and work for new decks", async () => {
    const user = await signUpClient("lib-limit@example.com");
    for (const id of ["ocean", "forest", "sunset"]) {
      const res = await call("POST", `/api/styles/library/${id}`, { cookie: user.cookie });
      expect(res.status).toBe(201);
      created.push(((await res.json()) as StyleMeta).id);
    }
    const { brandStyleCount } = await import("../src/style/library.ts");
    expect(await brandStyleCount(user.workspaceId)).toBe(0);
    const form = new FormData();
    form.set("title", "From a preset");
    form.set("styleId", created[0]!);
    form.set("quick", "true");
    const { handle } = await import("../src/app.ts");
    const res = await handle(new Request("http://localhost:3030/api/decks", { method: "POST", headers: { cookie: user.cookie }, body: form }));
    expect(res.status).toBe(201);
    const made = (await res.json()) as { id: string; slides: unknown[] };
    expect(made.slides.length).toBe(1);
    const { deleteDeck } = await import("../src/deck/store.ts");
    await deleteDeck(made.id);
    await db()`delete from decks where id = ${made.id}`;
  });
});
