export type ThemeFonts = { latin: string | null; complex: string | null; khmer: string | null };

export type PptxTheme = {
  name: string | null;
  colors: Record<string, string>;
  majorFont: ThemeFonts;
  minorFont: ThemeFonts;
};

export type TextLine = { x0: number; y0: number; x1: number; y1: number; text: string };

export type PdfPageLayout = { widthPt: number; heightPt: number; lines: TextLine[] };

export type BulletGlyph = "dot" | "dash" | "number" | "none";

export type DesignMetrics = {
  pageWidthPt: number;
  pageHeightPt: number;
  sampledPages: number;
  marginTopPt: number;
  marginRightPt: number;
  marginBottomPt: number;
  marginLeftPt: number;
  columns: number;
  gutterPt: number;
  titlePt: number;
  subtitlePt: number;
  bodyPt: number;
  captionPt: number;
  numberPt: number;
  lineHeight: number;
  bulletGlyph: BulletGlyph;
  bulletIndentPt: number;
  bulletGapPt: number;
  centeredTitles: boolean;
  pageNumberCorner: "top-left" | "top-right" | "bottom-left" | "bottom-right" | "none";
};

export type DesignRules = {
  source: "measured" | "ai" | "mixed" | "default";
  metrics: DesignMetrics | null;
  titlePlacement: string;
  bulletStyle: string;
  numberStyle: string;
  imageStyle: string;
  spacing: string;
  typography: string;
  colorRoles: string[];
  constraints: string[];
};

export type FileFacts = {
  origin: "pptx" | "pdf";
  slideSize: { widthEmu: number; heightEmu: number; aspect: string } | null;
  theme: PptxTheme | null;
  usedFonts: { name: string; count: number; bold?: boolean }[];
  khmerFonts: { name: string; count: number }[];
  usedColors: { hex: string; count: number }[];
  colorSource: "file" | "pixels";
  renderedColors?: { hex: string; count: number }[];
  layoutUsage: { name: string; count: number }[];
  slideLayouts: (string | null)[];
  slideTexts: string[];
  pageLayouts?: PdfPageLayout[];
  logoCandidates: { file: string; bytes: number; reason: string }[];
};

export type ReferencePage = {
  sourceFile: string;
  pageNumber: number;
  image: string;
  text: string;
  layoutName: string | null;
};

export type IngestedFile = {
  file: string;
  kind: "pdf" | "pptx" | "image" | "office";
  totalPages: number;
  pages: ReferencePage[];
  facts: FileFacts | null;
  warnings: string[];
};

export const LAYOUT_IDS = [
  "title",
  "section",
  "agenda",
  "bullets",
  "two-column",
  "image-left",
  "image-right",
  "full-image",
  "big-number",
  "cards",
  "quote",
  "chart",
  "table",
  "timeline",
  "comparison",
  "closing",
] as const;

export type LayoutId = (typeof LAYOUT_IDS)[number];

export type DecorFlags = { topBar: boolean; sideBar: boolean; bottomBar: boolean; cornerShape: boolean; wash?: boolean; waves?: boolean };

export type StyleProfile = {
  name: string;
  summary: string;
  aspect: "16:9" | "4:3" | "other";
  palette: {
    primary: string;
    secondary: string;
    accent: string;
    background: string;
    surface: string;
    text: string;
    mutedText: string;
  };
  fonts: {
    heading: string;
    body: string;
    khmerHeading: string | null;
    khmerBody: string | null;
    alsoUsed: string[];
  };
  typography: {
    titleSize: "small" | "medium" | "large" | "huge";
    titleCase: "sentence" | "title" | "upper";
    alignment: "left" | "center" | "mixed";
    weight: "light" | "regular" | "bold";
  };
  layouts: { id: LayoutId; description: string; frequency: "often" | "sometimes" | "rare" }[];
  density: {
    level: "minimal" | "low" | "medium" | "high";
    maxBullets: number;
    maxWordsPerBullet: number;
    usesFullSentences: boolean;
  };
  tone: {
    voice: string;
    languages: string[];
    bilingualTitles: boolean;
    notes: string;
  };
  imagery: {
    usage: "none" | "light" | "moderate" | "heavy";
    style: string;
    subjects: string[];
    avoid: string[];
    textOverlay: "none" | "dark-scrim" | "light-scrim" | "side-panel";
  };
  decoration: {
    background: string;
    shapes: string;
    accents: string;
  };
  logo: {
    present: boolean;
    position: "top-left" | "top-right" | "bottom-left" | "bottom-right" | "center" | "none";
    file: string | null;
  };
  decorFlags?: DecorFlags | null;
  rules: DesignRules;
  doNots: string[];
  exemplarPages: string[];
  provenance: {
    colorsSnapped: string[];
    fontsFrom: "file" | "ai" | "mixed";
    model: string;
    analyzedAt: string;
  };
};

export type StyleMeta = {
  id: string;
  name: string;
  status: "processing" | "ingested" | "analyzed" | "failed";
  error: string | null;
  sources: string[];
  createdAt: string;
  updatedAt: string;
  warnings: string[];
  analysisCost?: number;
  preset?: string;
};
