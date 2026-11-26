import type Anthropic from "@anthropic-ai/sdk";

/**
 * Claude API list prices, USD per million tokens, from
 * platform.claude.com/docs/en/about-claude/pricing (checked 2026-11-21).
 * Update this table if Anthropic changes prices or you switch models.
 *
 * This is an ESTIMATE of what each request cost. Anthropic has no public
 * endpoint for an individual account's credit balance, so the app computes
 * spend itself from the usage block every response returns.
 */
type Rates = {
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
};

const PRICES: Record<string, Rates> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheWrite5m: 10, cacheWrite1h: 16, cacheRead: 0.2 },
  "claude-opus-5-5": { input: 4, output: 20, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1 },
  // Haiku 5.5 short-prompt (<=100k tokens) rate — this app's prompts stay well under that.
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheWrite5m: 0.125, cacheWrite1h: 0.2, cacheRead: 0.01 },
  "claude-opus-5": { input: 5, output: 25, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 },
  "claude-sonnet-5": { input: 2, output: 10, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.2 },
};

/** $10 per 1,000 web searches, on top of token costs. */
const WEB_SEARCH_USD = 0.01;

function ratesFor(model: string): { rates: Rates; known: boolean } {
  // Responses report dated ids (e.g. "claude-sonnet-5-20260630"); match the
  // longest table key that prefixes the model id.
  const key = Object.keys(PRICES)
    .filter((k) => model.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  if (key) return { rates: PRICES[key], known: true };
  // Unknown model: fall back to Sonnet 5 rates and flag it.
  return { rates: PRICES["claude-sonnet-5"], known: false };
}

export type RequestCost = {
  usd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  webSearches: number;
  priceKnown: boolean;
};

export function costOf(model: string, usage: Anthropic.Usage): RequestCost {
  const { rates, known } = ratesFor(model);
  const perTok = (rate: number, n: number) => (rate * n) / 1_000_000;

  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  // Split cache writes by TTL when the API reports it; otherwise assume 1h,
  // which is the TTL this app always requests.
  const write1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? cacheWrite;
  const write5m = usage.cache_creation?.ephemeral_5m_input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const searches = usage.server_tool_use?.web_search_requests ?? 0;

  const usd =
    perTok(rates.input, usage.input_tokens) +
    perTok(rates.output, usage.output_tokens) +
    perTok(rates.cacheWrite1h, write1h) +
    perTok(rates.cacheWrite5m, write5m) +
    perTok(rates.cacheRead, cacheRead) +
    searches * WEB_SEARCH_USD;

  return {
    usd,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    webSearches: searches,
    priceKnown: known,
  };
}

export function addCosts(a: RequestCost, b: RequestCost): RequestCost {
  return {
    usd: a.usd + b.usd,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    webSearches: a.webSearches + b.webSearches,
    priceKnown: a.priceKnown && b.priceKnown,
  };
}

export const ZERO_COST: RequestCost = {
  usd: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  webSearches: 0,
  priceKnown: true,
};
