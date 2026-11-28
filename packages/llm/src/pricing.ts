import pricingData from './pricing-data.json';
import type { LlmUsageCost } from './types/client-interface';
import { isGpt56OrLater, OPENAI_CACHE_WRITE_MULTIPLIER_30M } from './utils/prompt-cache';

export interface ModelPricing {
  inputPerMillion: number;
  outputPerMillion: number;
  cachedInputPerMillion?: number;
  /**
   * Price per million cache-write input tokens. When absent, the write price
   * is `inputPerMillion * defaultCacheWriteMultiplier(model)`.
   */
  cacheWriteInputPerMillion?: number;
}

export const MODEL_PRICING: Record<string, ModelPricing> = pricingData.models;

/**
 * Default cache-write multiplier on the uncached input rate.
 *
 * - GPT-5.6 and later (see `isGpt56OrLater`): 1.25. Doc quote: "For GPT-5.6 and
 *   later, cache writes cost 1.25× the standard, uncached input-token rate for
 *   the default 30-minute lifetime."
 * - Older OpenAI models and every non-OpenAI model: 1.0 ("No additional
 *   cache-write charge"). Other providers report no write tokens through this
 *   package today, so the value has no effect for them.
 */
export function defaultCacheWriteMultiplier(model: string): number {
  if (isGpt56OrLater(model)) return OPENAI_CACHE_WRITE_MULTIPLIER_30M;
  return 1;
}

export interface UsageCostOptions {
  /** Model id; selects the default cache-write multiplier. */
  model: string;
  pricing: ModelPricing;
  /** All input tokens, as reported by the provider (includes cached reads and writes). */
  promptTokens: number;
  completionTokens: number;
  /** Billed cache reads. OpenAI: `input_tokens_details.cached_tokens`. */
  cachedTokens?: number;
  /** Cache-write tokens. OpenAI: `input_tokens_details.cache_write_tokens`. */
  cacheWriteTokens?: number;
  /**
   * Overrides the write rate as a multiple of `inputPerMillion`
   * (e.g. 2.5 for the 12-hour lifetime). Takes precedence over
   * `pricing.cacheWriteInputPerMillion` and the model default.
   */
  cacheWriteMultiplier?: number;
}

function resolveCacheWritePerMillion(options: UsageCostOptions): number {
  const { model, pricing, cacheWriteMultiplier } = options;
  if (cacheWriteMultiplier !== undefined) return pricing.inputPerMillion * cacheWriteMultiplier;
  if (pricing.cacheWriteInputPerMillion !== undefined) return pricing.cacheWriteInputPerMillion;
  return pricing.inputPerMillion * defaultCacheWriteMultiplier(model);
}

/**
 * The cost formula, exported so apps with their own price table use the same
 * arithmetic:
 *
 *   (prompt - cached - writes) * input
 *   + cached * cachedInput
 *   + writes * writePrice
 *   + completion * output
 *
 * OpenAI states the counts do not overlap ("`cached_tokens` counts billed
 * reads and excludes tokens charged as writes"), so they are subtracted from
 * the prompt total separately.
 *
 * It does not throw when cached + writes exceed the prompt tokens. The
 * pre-3.15 formula did not either, and the Anthropic client passes
 * `cache_read_input_tokens` as `cachedTokens`, so a throw here could fail a
 * call that already succeeded (and was paid for).
 */
export function computeUsageCost(options: UsageCostOptions): LlmUsageCost {
  const { pricing, promptTokens, completionTokens } = options;
  const cached = options.cachedTokens ?? 0;
  const writes = options.cacheWriteTokens ?? 0;
  const uncachedInput = promptTokens - cached - writes;

  const input = (uncachedInput / 1_000_000) * pricing.inputPerMillion;
  const output = (completionTokens / 1_000_000) * pricing.outputPerMillion;
  const cachedInput = pricing.cachedInputPerMillion ? (cached / 1_000_000) * pricing.cachedInputPerMillion : 0;
  const cacheWrite = (writes / 1_000_000) * resolveCacheWritePerMillion(options);

  return {
    input,
    output,
    cachedInput,
    cacheWrite,
    total: input + cachedInput + cacheWrite + output,
  };
}

/**
 * Looks up `model` in `MODEL_PRICING` and applies `computeUsageCost`.
 *
 * @returns The cost, or null when the model has no pricing entry.
 */
export function calculateModelUsageCost(options: Omit<UsageCostOptions, 'pricing'>): LlmUsageCost | null {
  const pricing = MODEL_PRICING[options.model];
  if (!pricing) return null;
  return computeUsageCost({ ...options, pricing });
}

/**
 * Positional form kept for existing callers. It knows no cache writes; use
 * `calculateModelUsageCost` to price them.
 */
export function calculateUsageCost(
  model: string,
  promptTokens: number,
  completionTokens: number,
  cachedTokens?: number,
): LlmUsageCost | null {
  return calculateModelUsageCost({ model, promptTokens, completionTokens, cachedTokens });
}
