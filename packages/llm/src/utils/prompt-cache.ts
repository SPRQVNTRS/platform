/**
 * Prompt-cache facts for OpenAI models, shared by the pricing formula and the
 * OpenAI request builder.
 *
 * Source: https://developers.openai.com/api/docs/guides/prompt-caching
 * (read 2026-11-28).
 */

/**
 * "For GPT-5.6 and later, cache writes cost 1.25× the standard, uncached
 * input-token rate for the default 30-minute lifetime."
 *
 * Earlier models: "No additional cache-write charge".
 * The 12-hour lifetime (`prompt_cache_options.ttl: "12h"`) costs 2.5×; this
 * package never requests it, so 1.25× is the default write rate.
 */
export const OPENAI_CACHE_WRITE_MULTIPLIER_30M = 1.25;

/**
 * "The minimum cacheable prompt length is 1,024 tokens for GPT-5.6 and later".
 */
export const OPENAI_MIN_CACHEABLE_PREFIX_TOKENS = 1024;

/**
 * Rough token estimate (4 characters per token). The package has no
 * tokenizer; this is only used to decide whether a prefix is long enough to
 * be worth an explicit cache breakpoint.
 */
export function estimateTokenCount(text: string): number {
  return Math.ceil(text.length / 4);
}

const GPT_VERSION_PATTERN = /^(?:openai\/)?gpt-(\d+)(?:\.(\d+))?(?:-|$)/;

/**
 * True for OpenAI models of generation GPT-5.6 and later.
 *
 * This is the model group the prompt-caching guide calls "GPT-5.6 and later":
 * explicit breakpoints are supported, writes are billed (1.25×) and the
 * minimum cacheable prefix is 1,024 tokens.
 *
 * Matches bare ids and OpenRouter `openai/` ids:
 *   gpt-5.6-luna, gpt-5.6-sol-pro, gpt-6-luna, gpt-6.2-sol, openai/gpt-5.6-terra → true
 *   gpt-5.5, gpt-5.4-mini, gpt-5-mini, gpt-4o, gpt-4.1, o3, gpt-oss-120b → false
 */
export function isGpt56OrLater(model: string): boolean {
  const match = GPT_VERSION_PATTERN.exec(model);
  if (!match) return false;

  const major = Number(match[1]);
  const minor = Number(match[2] ?? 0);
  if (major !== 5) return major > 5;
  return minor >= 6;
}

/**
 * Joins a cache prefix and a prompt into one string, for providers that have
 * no split request shape here. The model still receives the prefix text.
 */
export function joinCachePrefix({ cachePrefix, prompt }: { cachePrefix?: string; prompt: string }): string {
  if (!cachePrefix) return prompt;
  return `${cachePrefix}\n\n${prompt}`;
}
