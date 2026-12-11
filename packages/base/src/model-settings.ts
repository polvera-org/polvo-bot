// The text settings for models and prices shared by harness plugins.
interface ModelPrice {
  inputMicrousdPerMTok: number;
  outputMicrousdPerMTok: number;
  cacheReadMicrousdPerMTok?: number;
  cacheWriteMicrousdPerMTok?: number;
  pricedAt: string;
}

const microusd = (usd: number): number => Math.round(usd * 1_000_000);

/** A model id as a provider takes it: no space, no control character, not empty. */
export const MODEL_ID = /^[\w.:/@+-]{1,200}$/;

/** Where an owner's price came from, in `price.pricedAt`: the setting has no date. */
const OWNER_PRICED = "plugin setting";
/** USD per million tokens, plain decimal. Above this it is a typo, not a price. */
const USD = /^\d{1,5}(?:\.\d{1,6})?$/;
const MAX_USD = 10_000;

export const modelPriceLines = (value: unknown): string[] =>
  typeof value === "string"
    ? value
        .split(/[\n;]/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

/** One `id = input / output [/ cache read [/ cache write]]` line, or null. */
export function parseModelPriceLine(line: string): [string, ModelPrice] | null {
  const eq = line.indexOf("=");
  if (eq < 0) return null;
  const id = line.slice(0, eq).trim();
  const parts = line
    .slice(eq + 1)
    .split("/")
    .map((s) => s.trim());
  if (!MODEL_ID.test(id) || parts.length < 2 || parts.length > 4) return null;
  if (!parts.every((p) => USD.test(p) && Number(p) <= MAX_USD)) return null;
  const [input, output, read, write] = parts.map(Number);
  return [
    id,
    {
      inputMicrousdPerMTok: microusd(input!),
      outputMicrousdPerMTok: microusd(output!),
      ...(read !== undefined ? { cacheReadMicrousdPerMTok: microusd(read) } : {}),
      ...(write !== undefined ? { cacheWriteMicrousdPerMTok: microusd(write) } : {}),
      pricedAt: OWNER_PRICED,
    },
  ];
}

/**
 * The `modelPrices` setting: one `model = input / output [/ cache read [/ cache write]]` per line
 * (or separated by `;`), in USD per million tokens. The last line for an id counts; a line that is
 * not one is dropped (`modelPriceProblems` says which).
 */
export function modelPricesFromSetting(value: unknown): Map<string, ModelPrice> {
  const prices = new Map<string, ModelPrice>();
  for (const line of modelPriceLines(value)) {
    const read = parseModelPriceLine(line);
    if (read) prices.set(read[0], read[1]);
  }
  return prices;
}

export function modelIdsFromSetting(value: unknown): string[] {
  const ids = typeof value === "string" ? value.split(/[\n,]/).map((s) => s.trim()) : [];
  return [...new Set(ids.filter((id) => MODEL_ID.test(id)))];
}

/** The field names for a provider's settings. */
export function providerSettingsKeys(provider: string) {
  const suffix = provider.replaceAll("-", "_");
  return {
    models: `models_${suffix}`,
    prices: `modelPrices_${suffix}`,
    baseUrl: `baseUrl_${suffix}`,
    apiKey: `apiKey_${suffix}`,
  };
}
