import type { Slide } from "../deck/types.ts";
import type { LayoutId, StyleProfile } from "../types.ts";
import { LAYOUT_IDS } from "../types.ts";
import { imageAspectForSlot, LAYOUT_CONTRACT } from "./contract.ts";

export function blankSlide(id: string, layout: LayoutId): Slide {
  return {
    id,
    layout,
    title: "",
    subtitle: null,
    kicker: null,
    bullets: [],
    body: null,
    columns: [],
    cards: [],
    number: null,
    quote: null,
    chart: null,
    table: null,
    timeline: [],
    image: null,
    notes: "",
    locked: false,
    comments: [],
  };
}

export const SAMPLE_PROFILE: StyleProfile = {
  name: "Sample",
  summary: "",
  aspect: "16:9",
  palette: { primary: "#1F4E79", secondary: "#2E75B6", accent: "#F2A93B", background: "#FFFFFF", surface: "#F3F5F7", text: "#1F2933", mutedText: "#6B7785" },
  fonts: { heading: "Inter", body: "Inter", khmerHeading: "Kantumruy Pro", khmerBody: "Kantumruy Pro", alsoUsed: [] },
  typography: { titleSize: "large", titleCase: "sentence", alignment: "left", weight: "bold" },
  layouts: LAYOUT_IDS.map((id) => ({ id, description: "", frequency: "sometimes" as const })),
  density: { level: "medium", maxBullets: 5, maxWordsPerBullet: 12, usesFullSentences: false },
  tone: { voice: "clear", languages: ["km", "en"], bilingualTitles: true, notes: "" },
  imagery: { usage: "moderate", style: "", subjects: [], avoid: [], textOverlay: "dark-scrim" },
  decoration: { background: "", shapes: "", accents: "" },
  logo: { present: true, position: "top-right", file: null },
  decorFlags: null,
  rules: { source: "default", metrics: null, titlePlacement: "", bulletStyle: "", numberStyle: "", imageStyle: "", spacing: "", typography: "", colorRoles: [], constraints: [] },
  doNots: [],
  exemplarPages: [],
  provenance: { colorsSnapped: [], fontsFrom: "ai", model: "sample", analyzedAt: "" },
};

export function sampleSlide(layout: LayoutId, aspect: "16:9" | "4:3" = "16:9"): Slide {
  const s = blankSlide(`sample-${layout}`, layout);
  const slot = LAYOUT_CONTRACT[layout].imageSlot;
  switch (layout) {
    case "title":
      s.kicker = "Ministry of Health · 2026";
      s.title = "ប្រព័ន្ធគ្រប់គ្រង · Management system";
      s.subtitle = "Annual review of digital patient care services";
      break;
    case "section":
      s.kicker = "02";
      s.title = "ការវិភាគ · Analysis";
      s.subtitle = "What the data tells us";
      break;
    case "agenda":
      s.title = "Agenda";
      s.bullets = ["Context and goals", "ស្ថានភាពបច្ចុប្បន្ន · Current situation", "Key findings", "Recommendations", "Next steps"];
      break;
    case "bullets":
      s.title = "Key findings";
      s.body = "Three changes made the biggest difference this year.";
      s.bullets = ["Wait times fell by 30% in pilot clinics", "ការចុះឈ្មោះអ្នកជំងឺតាមប្រព័ន្ធឌីជីថល", "Staff training reached all 24 provinces", "Data quality checks run every week"];
      break;
    case "two-column":
    case "comparison":
      s.title = layout === "comparison" ? "Before and after" : "Two priorities";
      s.columns = [
        { heading: layout === "comparison" ? "Before" : "Access", bullets: ["Paper records", "Long queues", "No follow-up"] },
        { heading: layout === "comparison" ? "After" : "Quality", bullets: ["Digital records", "Booked visits", "SMS reminders"] },
      ];
      if (layout === "comparison") s.body = "Rollout completed in 18 months across all pilot sites.";
      break;
    case "image-left":
    case "image-right":
      s.title = "Care closer to home";
      s.bullets = ["Mobile teams visit remote villages", "Community health workers trained", "Referrals tracked end to end"];
      break;
    case "full-image":
      s.title = "Every patient counts";
      s.subtitle = "សុខភាពសម្រាប់ទាំងអស់គ្នា";
      break;
    case "big-number":
      s.title = "Patients served";
      s.number = { value: "1.2M", label: "patients registered", caption: "Up from 640k in 2024" };
      s.body = "Registration doubled after the switch to digital intake at district hospitals.";
      break;
    case "cards":
      s.title = "Our three pillars";
      s.cards = [
        { heading: "Access", text: "Clinics within 10 km of every village.", icon: null },
        { heading: "Quality", text: "Standard care protocols for common conditions.", icon: null },
        { heading: "Data", text: "One record per patient, shared securely.", icon: null },
      ];
      break;
    case "quote":
      s.title = "From the field";
      s.quote = { text: "For the first time, I can see a patient's full history before they sit down.", author: "District nurse, Kampong Cham" };
      break;
    case "chart":
      s.title = "Monthly registrations";
      s.chart = { type: "bar", labels: ["Jan", "Feb", "Mar", "Apr", "May", "Jun"], series: [{ name: "2025", values: [42, 48, 55, 61, 70, 82] }, { name: "2024", values: [30, 31, 35, 36, 40, 41] }] };
      s.body = "Growth accelerated after the April rollout.";
      break;
    case "table":
      s.title = "Province results";
      s.table = {
        headers: ["Province", "Clinics", "Patients", "Change"],
        rows: [
          ["Phnom Penh", "42", "310k", "+28%"],
          ["Siem Reap", "18", "96k", "+35%"],
          ["Battambang", "21", "88k", "+19%"],
          ["Kampot", "9", "41k", "+22%"],
        ],
      };
      break;
    case "timeline":
      s.title = "Roadmap";
      s.timeline = [
        { label: "2024", text: "Pilot in 3 provinces" },
        { label: "2025", text: "National rollout" },
        { label: "2026", text: "Referral network" },
        { label: "2027", text: "Full integration" },
      ];
      break;
    case "closing":
      s.title = "អរគុណ · Thank you";
      s.subtitle = "Questions and discussion";
      break;
  }
  if (slot && LAYOUT_CONTRACT[layout].imageRequired) {
    s.image = { prompt: "Community health worker visiting a rural home", slot, aspect: imageAspectForSlot(slot, aspect), status: "none", file: null, seed: null, model: null, error: null, history: [] };
  }
  return s;
}
