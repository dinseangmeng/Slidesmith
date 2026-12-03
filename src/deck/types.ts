import type { LayoutId } from "../types.ts";

export type ImageSlot = "full-bg" | "left-half" | "right-half" | "card" | "inline";

export type ImageAspect = "16:9" | "4:3" | "1:1" | "3:4" | "9:16";

export type ImageStatus = "none" | "pending" | "generating" | "done" | "failed" | "uploaded";

export type ImageSpec = {
  prompt: string;
  slot: ImageSlot;
  aspect: ImageAspect;
  status: ImageStatus;
  file: string | null;
  seed: number | null;
  model: string | null;
  error: string | null;
  history: string[];
  notes?: Record<string, string>;
};

export type CardImage = { file: string | null; status: ImageStatus; error: string | null; model: string | null; prompt: string; history?: string[]; notes?: Record<string, string> };

export type SlideCard = { heading: string; text: string; icon: string | null; image?: CardImage | null };

export type ChartType = "bar" | "line" | "pie" | "doughnut";

export type CommentStatus = "open" | "applied" | "resolved";

export type SlideComment = {
  id: string;
  text: string;
  status: CommentStatus;
  createdAt: string;
  appliedAt: string | null;
  attachments: string[];
  changes: string | null;
  diff: string | null;
  kind: "comment" | "instruction" | "deck";
};

export type DesignColor = "primary" | "secondary" | "accent" | "text" | "mutedText" | "white" | "black";

export type LogoCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export type DesignBox = { x: number; y: number; w: number; h: number };

export const FONT_KEYS = ["title", "subtitle", "kicker", "body", "bullets", "columns", "cards", "cardHeading", "number", "quote", "table", "timeline", "chart"] as const;

export type FontKey = (typeof FONT_KEYS)[number];

export const ELEMENT_KINDS = ["text", "image", "shape"] as const;

export type ElementKind = (typeof ELEMENT_KINDS)[number];

export const SHAPE_KINDS = ["rect", "rounded", "ellipse", "line"] as const;

export type ShapeKind = (typeof SHAPE_KINDS)[number];

export type FreeElement = {
  id: string;
  kind: ElementKind;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  fontSize: number;
  color: string;
  bold: boolean;
  italic: boolean;
  align: "left" | "center" | "right";
  valign: "top" | "middle" | "bottom";
  file: string | null;
  fit: "cover" | "contain";
  shape: ShapeKind;
  fill: string;
  stroke: string;
  strokeWidth: number;
  opacity: number;
  behind: boolean;
};

export type SlideDesign = {
  textPosition: "left" | "center" | "right" | null;
  textAlign: "left" | "center" | "right" | null;
  overlay: "none" | "dark-scrim" | "light-scrim" | "side-panel" | null;
  titleColor: DesignColor | null;
  textColor: DesignColor | null;
  logo: { file: string; position: LogoCorner } | null;
  hideStyleLogo: boolean;
  background?: DesignColor | null;
  decorColor?: DesignColor | null;
  hideDecor?: boolean;
  fontScale?: Partial<Record<FontKey, number>> | null;
  boxes?: Record<string, DesignBox> | null;
  cardColumns?: number | null;
  cardHeight?: number | null;
  pageNumber?: LogoCorner | null;
  hidden?: string[] | null;
};

export const DESIGN_COLORS: readonly DesignColor[] = ["primary", "secondary", "accent", "text", "mutedText", "white", "black"];

export const LOGO_CORNERS: readonly LogoCorner[] = ["top-left", "top-right", "bottom-left", "bottom-right"];

export type SlideChart = { type: ChartType; labels: string[]; series: { name: string; values: number[] }[] };

export type Slide = {
  id: string;
  layout: LayoutId;
  title: string;
  subtitle: string | null;
  kicker: string | null;
  bullets: string[];
  body: string | null;
  columns: { heading: string; bullets: string[] }[];
  cards: SlideCard[];
  number: { value: string; label: string; caption: string | null } | null;
  quote: { text: string; author: string | null } | null;
  chart: SlideChart | null;
  table: { headers: string[]; rows: string[][] } | null;
  timeline: { label: string; text: string }[];
  image: ImageSpec | null;
  notes: string;
  locked: boolean;
  comments: SlideComment[];
  elements?: FreeElement[];
  design?: SlideDesign | null;
  fit?: Record<string, number>;
  overflow?: string[];
};

export type OutlineItem = { id: string; layout: LayoutId; title: string; keyPoints: string[]; needsImage: boolean };

export type DeckLanguage = "km" | "en" | "fr" | "km+en" | "fr+en";

export type DeckStatus = "draft" | "outlining" | "outlined" | "writing" | "written" | "imaging" | "ready" | "failed";

export type DeckSource = { file: string; kind: string; chars: number };

export type DeckUsage = { promptTokens: number; completionTokens: number; cost: number; calls: number };

export type Deck = {
  id: string;
  title: string;
  styleId: string;
  language: DeckLanguage;
  aspect: "16:9" | "4:3";
  audience: string;
  goal: string;
  instructions: string;
  slideCount: number;
  status: DeckStatus;
  error: string | null;
  issues: string[];
  sources: DeckSource[];
  outline: OutlineItem[];
  slides: Slide[];
  imageReferenceFile: string | null;
  comments: SlideComment[];
  usage: DeckUsage;
  createdAt: string;
  updatedAt: string;
};

export const DECK_LANGUAGES: readonly DeckLanguage[] = ["km", "en", "fr", "km+en", "fr+en"];

export const IMAGE_SLOTS: readonly ImageSlot[] = ["full-bg", "left-half", "right-half", "card", "inline"];

export const IMAGE_ASPECTS: readonly ImageAspect[] = ["16:9", "4:3", "1:1", "3:4", "9:16"];

export const CHART_TYPES: readonly ChartType[] = ["bar", "line", "pie", "doughnut"];

export type DeckPlan = {
  title: string;
  language: DeckLanguage;
  aspect: "16:9" | "4:3";
  slideCount: number;
  audience: string;
  goal: string;
  instructions: string;
  outlinePreview: string[];
};

export type DeckPlanResult = { plan: DeckPlan; issues: string[]; sources: { file: string; kind: string; chars: number }[] };
