export type TokenPrice = { inputPerMillion: number; outputPerMillion: number };

export const textModelPrices: Record<string, TokenPrice> = {
  "anthropic/claude-sonnet-4.5": { inputPerMillion: 3, outputPerMillion: 15 },
};

export const imageModelPricePerImage: Record<string, number> = {
  "google/gemini-2.5-flash-image": 0.039,
};

export const fallbackTextPrice: TokenPrice = { inputPerMillion: 3, outputPerMillion: 15 };
export const fallbackImagePrice = 0.04;
