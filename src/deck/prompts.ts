import { LAYOUT_CONTRACT } from "../layout/contract.ts";
import type { LayoutId, StyleProfile } from "../types.ts";
import { FONT_KEYS, type Deck, type DeckLanguage, type OutlineItem, type Slide } from "./types.ts";

const str = { type: "string" };
const strArr = { type: "array", items: str };
const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });
const enumOf = (values: readonly string[]) => ({ type: "string", enum: [...values] });

function obj(properties: Record<string, unknown>) {
  return { type: "object", additionalProperties: false, required: Object.keys(properties), properties };
}

export const ALWAYS_ALLOWED: LayoutId[] = ["title", "section", "closing"];

export function allowedLayouts(profile: StyleProfile): LayoutId[] {
  return [...new Set<LayoutId>([...profile.layouts.map((l) => l.id), ...ALWAYS_ALLOWED])];
}

export function outlineSchema(allowed: readonly LayoutId[]) {
  return obj({
    title: str,
    outline: {
      type: "array",
      items: obj({ layout: enumOf(allowed), title: str, keyPoints: strArr, needsImage: { type: "boolean" } }),
    },
  });
}

export function slideSchema(allowed: readonly string[]) {
  return obj(slideProperties(allowed));
}

export const IMAGE_ACTIONS = ["keep", "regenerate", "edit_current", "use_attachment", "generate_from_attachment", "remove"] as const;

export type ImageActionType = (typeof IMAGE_ACTIONS)[number];

export function sizesSchema(withBoxes: boolean) {
  return obj({
    cardColumns: { type: "integer" },
    cardHeight: { type: "integer" },
    fontScales: { type: "array", items: obj({ element: enumOf(FONT_KEYS), scale: { type: "number" } }) },
    ...(withBoxes ? { boxes: { type: "array", items: obj({ element: str, x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } }) } } : {}),
    reset: enumOf(["none", "fonts", "boxes", "all"]),
  });
}

export const SIZE_RULES = `Sizes (field design.sizes), control the size and position of everything on the slide. The canvas is measured in px (1280×720 for 16:9, 960×720 for 4:3); the slide's current measurements are listed with the slide. Leave everything unchanged unless the author asks about size, position, spacing or font size:
- fontScales: [{element, scale}] multiplies the style's default font size for that element (1 = default, 1.3 = 30% bigger, 0.8 = smaller; allowed 0.5-2.5). Elements: title, subtitle, kicker, body, bullets, columns, cards (card text), cardHeading (card titles), number, quote, table, timeline, chart. Empty array = keep.
- cardColumns: number of card columns (0 = keep, -1 = automatic). cardHeight: height of each card in px (0 = keep, -1 = fill the space). Use these for "make the cards smaller/taller", "2 per row".
- boxes: [{element, x, y, w, h}] moves or resizes one element exactly. element is one of the names in the measurements (title, subtitle, body, bullets, colA, colB, image, logo, logo2, chart, table, timeline, number, quote, card0, card1, …). Use -1 for any value to keep the current one. Keep elements inside the canvas and avoid overlapping text. Empty array = keep.
- reset: "fonts" clears font scales, "boxes" clears moved/resized elements and card grid settings, "all" both, "none" keeps.
Text automatically shrinks to fit its box, so when the author wants bigger text, also give the box enough room.
Re-arranging ("put the title top left", "make the picture take the whole slide", "move X under Y") means moving and resizing boxes with boxes (and hiding parts or changing the layout when that fits better). textAlign only aligns text inside its box and never moves anything. When content is removed, use the freed space: enlarge what remains.`;

export function elementItemSchema() {
  return obj({
    id: str,
    kind: enumOf(["text", "image", "shape"]),
    x: { type: "number" },
    y: { type: "number" },
    w: { type: "number" },
    h: { type: "number" },
    text: str,
    fontSize: { type: "number" },
    color: str,
    bold: { type: "boolean" },
    align: enumOf(["left", "center", "right"]),
    shape: enumOf(["rect", "rounded", "ellipse", "line"]),
    fill: str,
    stroke: str,
    strokeWidth: { type: "number" },
    opacity: { type: "number" },
    behind: { type: "boolean" },
    attachment: str,
  });
}

export const ELEMENT_RULES = `Free elements and deleting parts (like a normal slide editor):
- elements: extra items placed freely on the slide on top of the layout. mode "keep" leaves them unchanged (items []), mode "replace" sets the full list: include every existing element you want to keep with its id and values, change what was asked, drop the ones to delete, add new ones with id "" (a new id is created).
  Item fields: kind "text" | "image" | "shape"; x, y, w, h in px on the canvas; text and fontSize (pt) for text; color = text color; fill = background/fill; stroke + strokeWidth = border; colors are palette names (primary, secondary, accent, background, surface, text, mutedText), "white", "black", "none" or "#RRGGBB"; bold, align; shape "rect" | "rounded" | "ellipse" | "line"; opacity 0.05-1; behind = true draws the element behind the layout's own text and pictures (use it for background boxes, highlights and panels behind existing content), false draws it on top; attachment = an attachment label ("A1") for an image element. Keep every element fully inside the canvas. Unused fields: "" or 0 or false.
- hidden: parts of the layout to delete from this slide. mode "keep" or "replace" with the full list of hidden part names (title, subtitle, kicker, body, bullets, colA, colB, number, numberLabel, numberCaption, quote, quoteAuthor, chart, table, timeline, image). To delete a single card, remove it from cards instead. To remove the style logo use design.styleLogo "hide", the extra logo design.logo source "remove", the page number design.pageNumber "none".`;

export function slideRevisionSchema(allowed: readonly string[]) {
  return obj({
    ...slideProperties(allowed),
    changeSummary: str,
    imageAction: obj({ type: enumOf(IMAGE_ACTIONS), prompt: str, attachment: str }),
    extras: str,
  });
}

export const EXTRAS_RULES = `extras: a JSON object written as a string (escape it like any JSON string value) with the optional keys "design", "elements" and "hidden", following the rules above. Leave out keys you do not change; use "{}" when nothing besides the slide content changes. Example: "{\\"design\\":{\\"textPosition\\":\\"right\\",\\"sizes\\":{\\"boxes\\":[{\\"element\\":\\"title\\",\\"x\\":64,\\"y\\":48,\\"w\\":560,\\"h\\":110}]}},\\"hidden\\":{\\"mode\\":\\"replace\\",\\"names\\":[\\"subtitle\\"]}}".`;

export const DESIGN_RULES = `Slide design (field design), per-slide visual overrides. Every design field is text: use "keep" for every field the author does not ask about, and "default" to go back to the style's default. elements.mode and hidden.mode are "keep" or "replace"; sizes.reset is "none", "fonts", "boxes" or "all":
- textPosition "left" | "center" | "right": where the text block sits on title, section, closing and full-background image slides ("move the text to the right").
- textAlign "left" | "center" | "right": alignment of the text lines.
- overlay: the layer between a full-background picture and the text. "none" removes the dark or light tint completely ("remove the dark color/shadow behind the text"), "dark-scrim" darkens, "light-scrim" lightens, "side-panel" puts the text on a solid panel on the textPosition side.
- titleColor / textColor: palette color names ("primary", "secondary", "accent", "text", "mutedText") or "white" / "black". When removing the overlay on a picture, pick a color that stays readable on that picture.
- background: the slide's background color (palette name, "white" or "black"); "default" uses the style's background.
- decorColor: color of the style's decorative shapes (bars and the corner triangle). decor "hide" removes those shapes on this slide, "show" brings them back.
- pageNumber: shows the slide's number in a corner ("bottom-right", …), "none" hides it, "keep" leaves it. The number is the slide's position in the deck and updates automatically.
- logo: an extra logo on this slide. source is an attachment label ("A1") to place the author's logo, "keep" to leave it as it is (position is then used to move an existing extra logo), or "remove". position is a corner. When the author attaches a logo and says to add it, use design.logo, not imageAction.
- styleLogo: "hide" hides the style's own logo on this slide, "show" shows it again, "keep" leaves it.
The current design of the slide is in its "design" field (absent means style defaults).`;

export const IMAGE_ACTION_RULES = `Image action (field imageAction), decide what happens to the slide's picture:
- "keep": leave the current image as it is (prompt and attachment are then ""). Use this unless the instruction is about the picture, or the slide content changed so much that the picture no longer fits.
- "regenerate": generate a new picture. Put the new scene description in imageAction.prompt (English, scene only, never any text, letters, numbers or logos) and also in image.prompt.
- "edit_current": make a new picture that starts from the slide's current picture and changes it as described in imageAction.prompt (the full description of the wanted result). Use it for "combine the image with…", "add these labels/steps to the picture", "make the photo brighter", "same picture but…". Requires a current picture.
- Whenever the picture should look different, choose "regenerate" or "edit_current"; changing image.prompt with "keep" does nothing visible.
- "use_attachment": put an attached image (label in imageAction.attachment, e.g. "A1") on the slide exactly as it is. Use when the author says to use their photo, logo or screenshot.
- "generate_from_attachment": generate a new picture that follows an attached image (imageAction.attachment) as a visual reference, with imageAction.prompt describing the wanted result. Use when the author wants something "like this" or "in this style".
- "remove": take the picture off the slide.
Cards layout: every card can show its own picture above its heading. cards[].icon is a short English description of a simple icon for that card (e.g. "globe with network lines", "stethoscope"); the app generates the icon pictures automatically. Set icons when the author asks for icons or pictures per card, keep existing icon values otherwise, and use null to remove a card's icon. imageAction "regenerate" on a cards slide regenerates all card icons.
An image needs a layout with an image slot (title, section, image-left, image-right, full-image, closing). If the author wants a picture on a slide whose layout has none, change the layout to image-right or image-left and keep the text.
Attached images labelled A1, A2… come from the author's comments. "Current slide image" shows the picture the slide has now.`;

function slideProperties(allowed: readonly string[]) {
  return {
    id: str,
    layout: enumOf(allowed),
    title: str,
    subtitle: nullable(str),
    kicker: nullable(str),
    bullets: strArr,
    body: nullable(str),
    columns: { type: "array", items: obj({ heading: str, bullets: strArr }) },
    cards: { type: "array", items: obj({ heading: str, text: str, icon: nullable(str) }) },
    number: nullable(obj({ value: str, label: str, caption: nullable(str) })),
    quote: nullable(obj({ text: str, author: nullable(str) })),
    chart: nullable(
      obj({
        type: enumOf(["bar", "line", "pie", "doughnut"]),
        labels: strArr,
        series: { type: "array", items: obj({ name: str, values: { type: "array", items: { type: "number" } } }) },
      }),
    ),
    table: nullable(obj({ headers: strArr, rows: { type: "array", items: strArr } })),
    timeline: { type: "array", items: obj({ label: str, text: str }) },
    image: nullable(obj({ prompt: str })),
    notes: str,
  };
}

export function slidesSchema(allowed: readonly string[]) {
  return obj({ slides: { type: "array", items: slideSchema(allowed) } });
}

export const SUMMARY_SCHEMA = obj({ summary: str });

export function languageRules(language: DeckLanguage, bilingualTitles: boolean): string {
  const never =
    "Never transliterate Khmer into Latin letters; Khmer words stay in Khmer script. Keep names, acronyms and numbers as written in the source. Khmer text extracted from PDFs can be missing subscript consonants (coeng, e.g. ប្ព័ន្ធ for ប្រព័ន្ធ); always write correct, complete Khmer spelling.";
  switch (language) {
    case "km":
      return `Write all slide text in Khmer (Khmer script). Technical terms with no common Khmer word may stay in English. ${never}`;
    case "en":
      return "Write all slide text in English.";
    case "fr":
      return "Write all slide text in French.";
    case "km+en":
      return [
        "The deck is bilingual Khmer + English.",
        bilingualTitles ? 'Titles are bilingual: "<Khmer> · <English>" (Khmer first, a middle dot, then the English translation).' : "Titles are in Khmer.",
        "Bullets, body text and other content are in Khmer, unless the source material is English-only, then write them in English.",
        never,
      ].join(" ");
    case "fr+en":
      return [
        "The deck is bilingual French + English.",
        bilingualTitles ? 'Titles are bilingual: "<French> · <English>".' : "Titles are in French.",
        "Body content is in French unless the source is English-only.",
      ].join(" ");
  }
}

export function rulesBrief(profile: StyleProfile) {
  const rules = profile.rules;
  if (!rules || rules.source === "default") return null;
  const metrics = rules.metrics;
  return {
    typeScale: rules.typography,
    titlePlacement: rules.titlePlacement,
    spacing: rules.spacing,
    bulletStyle: rules.bulletStyle,
    numberStyle: rules.numberStyle,
    imageStyle: rules.imageStyle,
    colorRoles: rules.colorRoles,
    constraints: rules.constraints,
    measured: metrics
      ? {
          marginsPt: { top: metrics.marginTopPt, right: metrics.marginRightPt, bottom: metrics.marginBottomPt, left: metrics.marginLeftPt },
          titlePt: metrics.titlePt,
          bodyPt: metrics.bodyPt,
          lineHeight: metrics.lineHeight,
          columns: metrics.columns,
          bulletGlyph: metrics.bulletGlyph,
        }
      : null,
  };
}

export function rulesBlock(profile: StyleProfile): string {
  const rules = rulesBrief(profile);
  if (!rules) return "";
  return `

Design rules learned from the reference deck (follow them; the renderer applies the measured ones itself, so do not fight them):
${JSON.stringify(rules)}`;
}

export function styleBrief(profile: StyleProfile) {
  return {
    summary: profile.summary,
    layouts: profile.layouts.map((l) => ({ id: l.id, frequency: l.frequency, description: l.description })),
    density: profile.density,
    tone: profile.tone,
    imageryUsage: profile.imagery.usage,
    doNots: profile.doNots,
  };
}

export function contractText(allowed: readonly LayoutId[]): string {
  return allowed
    .map((id) => {
      const c = LAYOUT_CONTRACT[id];
      const extra = [c.minItems ? `min ${c.minItems}` : "", c.maxItems ? `max ${c.maxItems}` : ""].filter(Boolean).join(", ");
      const image = c.imageSlot ? `; image slot ${c.imageSlot}${c.imageRequired ? " (image required)" : " (image optional)"}` : "";
      return `- ${id}: required ${c.required.join(" + ")}${c.oneOf ? " (with bullets or body)" : ""}${c.optional.length ? `; optional ${c.optional.join(", ")}` : ""}${extra ? `; items ${extra}` : ""}${image}`;
    })
    .join("\n");
}

export function audienceBlock(deck: Pick<Deck, "audience" | "goal" | "instructions">): string {
  return [deck.audience ? `Audience: ${deck.audience}` : "", deck.goal ? `Goal: ${deck.goal}` : "", deck.instructions ? `Extra instructions from the author: ${deck.instructions}` : ""]
    .filter(Boolean)
    .join("\n");
}

export function outlineSystemPrompt(profile: StyleProfile, deck: Deck, allowed: readonly LayoutId[]): string {
  return `You plan slide decks. Read the source material and produce an outline for a deck of about ${deck.slideCount} slides that will be written in the style described below.

Style (JSON): ${JSON.stringify(styleBrief(profile))}${rulesBlock(profile)}

Allowed layouts: ${allowed.join(", ")}
What each layout holds:
${contractText(allowed)}

Rules:
- The first slide uses layout "title" and the last uses "closing".${allowed.includes("agenda") && deck.slideCount >= 8 ? ' Add an "agenda" slide after the title when it helps.' : ""}
- Prefer layouts the style uses "often"; use "rare" ones sparingly.
- Never more than 2 consecutive slides with the same layout.
- Pick the layout that fits the content: a number worth highlighting -> big-number, data series -> chart, structured comparisons -> table or comparison, steps over time -> timeline, 2-12 parallel ideas -> cards (shown as a grid, several rows when needed).
- Each item has a short working title and 2-5 key points taken from the source (facts, numbers, names). Do not invent facts.
- needsImage is true only for layouts with an image slot where a picture adds meaning${profile.imagery.usage === "none" ? " (this style uses no imagery, so keep it false except for required slots)" : ""}.
- Language: ${languageRules(deck.language, profile.tone.bilingualTitles)}
${audienceBlock(deck)}
Return only JSON matching the schema.`;
}

export function slidesSystemPrompt(profile: StyleProfile, deck: Deck, allowed: readonly LayoutId[]): string {
  return `You write slide content that matches a learned presentation style. You fill structured fields; a renderer handles all visual design.

Style (JSON): ${JSON.stringify(styleBrief(profile))}${rulesBlock(profile)}

Layouts and the fields each one uses (leave every other field empty: "" / [] / null):
${contractText(allowed)}

Writing rules:
- Follow the outline item's layout exactly and keep its id.
- At most ${profile.density.maxBullets} bullets per list and about ${profile.density.maxWordsPerBullet} words per bullet. ${profile.density.usesFullSentences ? "Bullets may be full sentences." : "Bullets are short phrases, not full sentences."}
- Voice: ${profile.tone.voice}. ${profile.tone.notes}
- Respect the style's doNots.
- Use only facts from the source material. Numbers and names must match the source.
- title: short. subtitle and kicker only where they add value; kicker is a small label above the title (section number or category).
- big-number: number.value is the figure as text (e.g. "42%"), label says what it measures, caption gives context.
- chart: numeric values only, one value per label in each series; pie and doughnut use one series.
- table: at most 6 columns and 8 rows.
- timeline: 3-6 steps, each with a short label (date or phase) and text.
- cards: icon is a short English description of a simple icon for the card, or null for no icon.
- notes: 1-3 sentences of speaker notes for the presenter. Never describe edits or say what the author or the system will do.
- image: only for layouts with an image slot, when the outline item needs one. image.prompt describes the scene only: subject, setting, mood, composition. Never ask for text, letters, numbers, logos or charts in the image. Write image prompts in English.
- Language: ${languageRules(deck.language, profile.tone.bilingualTitles)}
${audienceBlock(deck)}
Return only JSON matching the schema.`;
}

export function compactOutline(outline: OutlineItem[]) {
  return outline.map((o, i) => ({ n: i + 1, id: o.id, layout: o.layout, title: o.title, keyPoints: o.keyPoints, needsImage: o.needsImage }));
}

const BOX_LABELS: Record<string, string> = {
  title: "slide title",
  subtitle: "subtitle",
  kicker: "kicker",
  body: "body text",
  bullets: "bullet list",
  colA: "left column",
  colB: "right column",
  number: "big number",
  numberLabel: "number label",
  numberCaption: "number caption",
  quote: "quote",
  quoteAuthor: "quote author",
  table: "table",
};

function overflowLabel(key: string): string {
  const card = key.match(/^(cardHeading|card|timelineLabel|timeline)(\d+)$/);
  if (card) {
    const n = Number(card[2]) + 1;
    return { cardHeading: `card ${n} title`, card: `card ${n} text`, timelineLabel: `timeline step ${n} label`, timeline: `timeline step ${n} text` }[card[1]!]!;
  }
  return BOX_LABELS[key] ?? key;
}

export function slideProblems(slide: Slide): string[] {
  const problems: string[] = [];
  if (slide.overflow?.length) problems.push(`Text does not fit even at the smallest allowed font size in: ${slide.overflow.map(overflowLabel).join(", ")}. Shorten that text, or give it more room (bigger box, fewer columns, smaller font scale).`);
  if (!slide.title.trim() && slide.layout !== "quote") problems.push("The slide title is empty.");
  if (slide.layout === "cards") {
    const empty = slide.cards.map((c, i) => (!c.text.trim() ? i + 1 : 0)).filter(Boolean);
    if (empty.length) problems.push(`Card ${empty.join(", ")} ${empty.length > 1 ? "have" : "has"} no description text (only a title).`);
    const long = slide.cards.map((c, i) => (c.heading.length > 45 || c.heading.split(/\s+/).length > 7 ? i + 1 : 0)).filter(Boolean);
    if (long.length) problems.push(`Card ${long.join(", ")} ${long.length > 1 ? "have titles that are" : "has a title that is"} a long sentence; card titles should be 1-5 words with the detail in the card text.`);
    const blank = slide.cards.map((c, i) => (!c.heading.trim() ? i + 1 : 0)).filter(Boolean);
    if (blank.length) problems.push(`Card ${blank.join(", ")} ${blank.length > 1 ? "have" : "has"} no title.`);
  }
  if (slide.layout === "bullets" || slide.layout === "agenda") {
    if (!slide.bullets.length) problems.push("The bullet list is empty.");
  }
  if ((slide.layout === "two-column" || slide.layout === "comparison") && slide.columns.some((c) => !c.bullets.length)) problems.push("A column has no bullets.");
  return problems;
}

export function slideForPrompt(slide: Slide) {
  const { fit, image, locked, comments, overflow, ...rest } = slide;
  void fit;
  void overflow;
  void locked;
  void comments;
  return { ...rest, image: image ? { prompt: image.prompt } : null };
}

export function commentInstruction(comments: { text: string; attachments?: string[] }[], labels: Map<string, string> = new Map()): string {
  const line = (c: { text: string; attachments?: string[] }) => {
    const att = (c.attachments ?? []).map((a) => labels.get(a)).filter(Boolean);
    return `${c.text || "(see attached image)"}${att.length ? ` [attached: ${att.join(", ")}]` : ""}`;
  };
  if (comments.length === 1) return `Apply this review comment from the author: ${line(comments[0]!)}`;
  return ["Apply all of these review comments from the author:", ...comments.map((c, i) => `${i + 1}. ${line(c)}`)].join("\n");
}

export const HISTORY_RULES = `Revision history: earlier requests on this slide and what was changed for each are listed oldest first. Treat them as decisions the author already made: keep their results unless the new request explicitly changes them. changeSummary: one or two short sentences in English saying concretely what you changed in this revision (text, layout, cards, design, image), for the history log.`;

export function historyBlock(entries: { text: string; status: string; changes: string | null; diff?: string | null; appliedAt: string | null; createdAt: string; kind: string }[]): string {
  const done = entries.filter((e) => e.status !== "open").slice(-15);
  if (!done.length) return "Revision history: none yet.";
  return [
    "Revision history of this slide (oldest first):",
    ...done.map((e, i) => {
      const when = (e.appliedAt ?? e.createdAt).slice(0, 16).replace("T", " ");
      const request = `${e.kind === "instruction" ? "AI instruction" : "Comment"}: ${e.text || "(image attached)"}`;
      const result = e.status === "resolved" ? "resolved by the author by hand" : e.changes ? `changed: ${e.changes}` : "applied";
      return `${i + 1}. [${when}] ${request} -> ${result}${e.diff ? ` (recorded facts: ${e.diff})` : ""}`;
    }),
  ].join("\n");
}

export const DECK_OPERATIONS = ["edit", "design_slide", "insert", "delete", "move", "design_all", "retitle_deck", "restyle", "add_element", "remove_element", "hide_part", "show_part"] as const;

export type DeckOperationType = (typeof DECK_OPERATIONS)[number];

export function deckPlanSchema(layouts: readonly string[]) {
  const position = enumOf(["keep", "default", "left", "center", "right"]);
  const color = enumOf(["keep", "default", "primary", "secondary", "accent", "text", "mutedText", "white", "black"]);
  return obj({
    summary: str,
    operations: {
      type: "array",
      items: obj({
        type: enumOf(DECK_OPERATIONS),
        slide: { type: "integer" },
        after: { type: "integer" },
        layout: enumOf(["keep", ...layouts]),
        instruction: str,
        attachments: strArr,
        design: obj({
          textPosition: position,
          textAlign: position,
          overlay: enumOf(["keep", "default", "none", "dark-scrim", "light-scrim", "side-panel"]),
          titleColor: color,
          textColor: color,
          background: color,
          decorColor: color,
          decor: enumOf(["keep", "hide", "show"]),
          pageNumber: enumOf(["keep", "none", "top-left", "top-right", "bottom-left", "bottom-right"]),
          styleLogo: enumOf(["keep", "hide", "show"]),
          sizes: sizesSchema(false),
        }),
        styleId: str,
        title: str,
        slides: { type: "array", items: { type: "integer" } },
        element: elementItemSchema(),
        target: str,
      }),
    },
  });
}

export const DECK_PLAN_RULES = `You plan changes to a whole slide deck from the author's comments. You do not write slide content yourself: you return a list of operations that the app executes in order, and edits are carried out by a slide writer that sees one slide at a time.

Operations (unused fields: slide 0, after 0, layout "keep", instruction "", attachments [], design all "keep", styleId "", title "", slides [], element with kind "text" and empty/zero values, target ""):
- "edit": rewrite one existing slide. slide = its number as listed below. instruction = a complete, self-contained instruction for that slide (the slide writer does not see the author's comment or other slides' instructions), including any facts it needs from the comment. It can change text, layout, cards (2-12, with icons), charts, tables, the picture (regenerate, use an attachment, generate from an attachment, remove), and the slide design (text position, overlay, colors, an extra logo). Put attachment labels the slide needs in attachments, e.g. ["A1"], and say in the instruction how to use them.
- "insert": add a new slide after slide number after (0 = at the very beginning). layout = its layout. instruction = what the new slide must contain, self-contained.
- "delete": remove slide number slide.
- "move": move slide number slide so it comes right after slide number after (0 = first).
- "design_all": apply the design values to every slide at once (no rewriting, no cost). Use it for every deck-wide visual request: background color, title or text colors, decoration color or hiding decorations, overlays, text position, page numbers. Values: textPosition/textAlign/overlay/titleColor/textColor/background/decorColor use "keep" (unchanged), "default" (style default) or a value; decor and styleLogo use "keep", "hide" or "show"; pageNumber uses "keep", "none" or a corner.
- Exceptions ("all slides except the first and last") are design_all followed by design_slide steps that undo it on the excluded slides, or one design_slide per included slide.
- design.sizes (design_all and design_slide): fontScales [{element, scale}] (1 = default; elements title, subtitle, kicker, body, bullets, columns, cards, cardHeading, number, quote, table, timeline, chart), cardColumns (0 keep, -1 automatic), cardHeight in px (0 keep, -1 fill), reset ("none", "fonts", "boxes", "all"). Exact moving or resizing of single elements needs an "edit" (the slide writer sees the measurements).
- "design_slide": apply the design values to one slide (slide = its number) without rewriting it. Use it for visual-only changes on specific slides: hide the decoration on slide 1, white background on slide 4, text on the right on slide 2. Same value rules as design_all. Use one design_slide per slide.
- Use "edit" only when content, layout or pictures must change (or an attached logo must be placed); its instruction may also mention design changes.
- Never emit an "edit" whose only purpose is something "design_all" already does.
- "add_element": add a free element (text box, image or shape) to the slides listed in slides ([] = every slide). element describes it (see the element fields: kind, x, y, w, h in px on the canvas, text, fontSize, colors, shape, opacity, attachment). Use it for footers, labels, watermarks, badges, lines, boxes or an attached image on several slides.
- "remove_element": delete free elements from the slides in slides ([] = every slide); target = an element id, or text that the element contains.
- "hide_part" / "show_part": delete or bring back a layout part on the slides in slides ([] = every slide); target = the part name (title, subtitle, kicker, body, bullets, colA, colB, number, quote, chart, table, timeline, image). For logos and page numbers use design values instead.
- Single-slide free editing (move, resize, delete or add something on one slide) can also be an "edit" whose instruction says exactly what to do.
- "retitle_deck": set the deck title to title.
- "restyle": switch the whole deck to another learned style, styleId from the list of styles.

Rules:
- Slide numbers always refer to the deck as listed below, before any operation runs.
- When the comment concerns every slide (translate, shorten, change tone), emit one "edit" per slide that actually needs it. Read each slide's content first: skip slides that already satisfy the request (for example already in the requested language), and mention skipped slides in summary.
- Do only what the author asks. Keep slides the comment does not mention unchanged.
- Each slide lists detected "problems" (text that does not fit, empty card descriptions, card titles that are long sentences…). When the author asks to fix a slide, its layout or "what looks wrong", write edit instructions that fix those concrete problems; never ask for something the slide already has.
- What the slides can change visually is limited to the design values listed above and to content/layout/pictures. If the author asks for something none of these can do, say so in summary instead of emitting edits that cannot achieve it.
- Earlier deck-level requests and what they changed are listed in the history; keep their results unless the new comment changes them.
- summary: one or two short sentences in English describing the plan, for the history log.`;

export function compactSlideForPlan(slide: Slide, n: number): Record<string, unknown> {
  const cut = (t: string, max = 90) => (t.length > max ? `${t.slice(0, max - 1)}…` : t);
  const content: string[] = [];
  if (slide.kicker) content.push(`kicker: ${slide.kicker}`);
  if (slide.subtitle) content.push(`subtitle: ${slide.subtitle}`);
  if (slide.bullets.length) content.push(`bullets: ${slide.bullets.map((b) => cut(b)).join(" | ")}`);
  if (slide.body) content.push(`body: ${cut(slide.body, 200)}`);
  if (slide.columns.length) content.push(`columns: ${slide.columns.map((c) => `${c.heading}: ${c.bullets.map((b) => cut(b, 70)).join(" / ")}`).join(" || ")}`);
  if (slide.cards.length) content.push(`cards: ${slide.cards.map((c) => `${c.heading}: ${cut(c.text, 70)}${c.icon ? ` [icon: ${c.icon}]` : ""}`).join(" | ")}`);
  if (slide.number) content.push(`number: ${slide.number.value} ${slide.number.label}${slide.number.caption ? ` (${slide.number.caption})` : ""}`);
  if (slide.quote) content.push(`quote: ${cut(slide.quote.text, 200)}`);
  if (slide.chart) content.push(`chart: ${slide.chart.type} of ${slide.chart.series.map((s) => s.name).join(", ")} over ${slide.chart.labels.join(", ")}`);
  if (slide.table) content.push(`table: ${slide.table.headers.join(" | ")} (${slide.table.rows.length} rows; first row: ${(slide.table.rows[0] ?? []).join(" | ")})`);
  if (slide.timeline.length) content.push(`timeline: ${slide.timeline.map((t) => `${t.label}: ${cut(t.text, 60)}`).join(" | ")}`);
  return {
    n,
    layout: slide.layout,
    title: slide.title,
    content: content.join("; ").slice(0, 1600),
    picture: slide.image ? (slide.image.file ? `yes (${slide.image.prompt.slice(0, 80)})` : "slot empty") : "none",
    design: slide.design ?? "style default",
    elements: slide.elements?.length ? slide.elements.map((e) => `${e.id}: ${e.kind}${e.kind === "text" ? ` "${e.text.slice(0, 40)}"` : e.kind === "shape" ? ` ${e.shape}` : ""} at ${e.x},${e.y} ${e.w}×${e.h}`) : undefined,
    problems: slideProblems(slide).length ? slideProblems(slide) : undefined,
    locked: slide.locked || undefined,
  };
}
