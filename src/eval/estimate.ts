export const COST_ESTIMATES = {
  analysisPerReference: 0.005,
  writePerDeck: 0.035,
  judgePerReference: 0.001,
  imagePerPicture: 0.039,
  picturesPerDeck: 5,
};

export type EvalFlags = { analyze: boolean; write: boolean; judge: boolean; images: boolean };

export function estimateCost(references: number, flags: EvalFlags): { total: number; lines: string[] } {
  const lines: string[] = [];
  let total = 0;
  const add = (label: string, each: number, note: string) => {
    const cost = each * references;
    total += cost;
    lines.push(`${label}: about $${cost.toFixed(2)} (${references} x $${each.toFixed(3)}, ${note})`);
  };
  if (flags.analyze) add("Style analysis", COST_ESTIMATES.analysisPerReference, "measured with deepseek-v4.1-flash, other models cost more");
  if (flags.write) add("Deck writing", COST_ESTIMATES.writePerDeck, "measured on 8 slides");
  if (flags.images) add("Images", COST_ESTIMATES.imagePerPicture * COST_ESTIMATES.picturesPerDeck, "price from the config file, about 5 pictures");
  if (flags.judge) add("AI judge", COST_ESTIMATES.judgePerReference, "measured with deepseek-v4.1-flash");
  return { total, lines };
}
