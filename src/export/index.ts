import { config } from "../config.ts";
import { deckDir, requireDeck } from "../deck/store.ts";
import { getStyle, styleDir } from "../store.ts";
import { exportPdf } from "./pdf.ts";
import { exportPptx } from "./pptx.ts";

export async function exportDeck(deckId: string, format: "pptx" | "pdf", opts: { origin?: string } = {}): Promise<{ file: string; url: string }> {
  const deck = await requireDeck(deckId);
  if (!deck.slides.length) throw new Error("Write the slides before exporting");
  const style = await getStyle(deck.styleId);
  if (!style?.profile) throw new Error("The deck's style has no profile");
  const dir = deckDir(deckId);
  const file =
    format === "pptx"
      ? await exportPptx(deck, style.profile, { deckDir: dir, styleDir: styleDir(deck.styleId) })
      : await exportPdf(deck, dir, opts.origin ?? `http://localhost:${config.port}`);
  return { file, url: `/api/decks/${encodeURIComponent(deckId)}/files/${file.split("/").map(encodeURIComponent).join("/")}` };
}
