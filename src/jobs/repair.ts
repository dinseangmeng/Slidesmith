import { getDeck, mutateDeck } from "../deck/store.ts";
import type { Deck } from "../deck/types.ts";

export const INTERRUPTED_JOB_ERROR = "Stopped before this finished. Run it again.";

const RUNNING_STATUSES = new Set<Deck["status"]>(["outlining", "writing", "imaging"]);
const BUSY_IMAGE_STATUSES = new Set(["pending", "generating"]);

function settledStatus(deck: Deck): Deck["status"] {
  if (deck.status === "outlining") return deck.outline.length ? "outlined" : "draft";
  if (!deck.slides.length) return deck.outline.length ? "outlined" : "draft";
  return deck.status === "imaging" ? "ready" : "written";
}

export async function repairInterruptedDeck(deckId: string | null): Promise<boolean> {
  if (!deckId) return false;
  const deck = await getDeck(deckId).catch(() => null);
  if (!deck || !RUNNING_STATUSES.has(deck.status)) return false;
  await mutateDeck(deckId, (d) => {
    if (!RUNNING_STATUSES.has(d.status)) return;
    d.status = settledStatus(d);
    d.error = INTERRUPTED_JOB_ERROR;
    for (const slide of d.slides) {
      if (slide.image && BUSY_IMAGE_STATUSES.has(slide.image.status)) slide.image = { ...slide.image, status: "none", error: INTERRUPTED_JOB_ERROR };
      for (const card of slide.cards) {
        if (card.image && BUSY_IMAGE_STATUSES.has(card.image.status)) card.image = { ...card.image, status: "none", error: INTERRUPTED_JOB_ERROR };
      }
    }
  }).catch(() => {});
  return true;
}
