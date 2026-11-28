import type { OpenAI } from 'openai';
import type { LlmTokenUsage, ReasoningEffortLevel } from '../types/client-interface';
import { calculateModelUsageCost } from '../pricing';
import {
  estimateTokenCount,
  isGpt56OrLater,
  OPENAI_MIN_CACHEABLE_PREFIX_TOKENS,
} from '../utils/prompt-cache';

/**
 * Request and usage shapes for the OpenAI Responses API prompt cache.
 *
 * The installed `openai` SDK has no types for `prompt_cache_options`,
 * `prompt_cache_breakpoint` or `usage.input_tokens_details.cache_write_tokens`.
 * The types below describe them from the prompt-caching guide
 * (https://developers.openai.com/api/docs/guides/prompt-caching, read 2026-11-28).
 */

/** `prompt_cache_breakpoint: { "mode": "explicit" }` on a content block. */
export interface PromptCacheBreakpoint {
  mode: 'explicit';
}

export interface CacheableInputText {
  type: 'input_text';
  text: string;
  prompt_cache_breakpoint?: PromptCacheBreakpoint;
}

export interface CacheableInputMessage {
  role: 'developer' | 'user';
  content: CacheableInputText[];
}

/** `prompt_cache_options.mode` ("implicit" | "explicit"). `ttl` is not used here. */
export interface PromptCacheOptions {
  mode: 'implicit' | 'explicit';
}

type SdkCreateParams = OpenAI.Responses.ResponseCreateParamsNonStreaming;

/** The request body this package sends for structured responses. */
export interface StructuredRequestBody extends Omit<SdkCreateParams, 'input'> {
  input: string | CacheableInputMessage[];
  prompt_cache_options?: PromptCacheOptions;
}

export interface BuildStructuredRequestOptions {
  model: string;
  reasoningEffort?: ReasoningEffortLevel;
  instructions: string;
  prompt: string;
  textFormat: OpenAI.Responses.ResponseFormatTextConfig;
  tools?: OpenAI.Responses.Tool[];
  cachePrefix?: string;
  promptCacheKey?: string;
}

interface CacheSplit {
  input: string | CacheableInputMessage[];
  promptCacheOptions?: PromptCacheOptions;
}

/**
 * Decides the `input` shape and cache mode.
 *
 * - No `cachePrefix` (or an empty one): `input` is the prompt string and no
 *   cache field is sent. This is the 3.12 request, unchanged.
 * - `cachePrefix` on GPT-5.6 and later, prefix of at least 1,024 estimated
 *   tokens: a developer message with the prefix and an explicit breakpoint,
 *   then a user message with the prompt, and `prompt_cache_options.mode:
 *   "explicit"`. Only the prefix is written to the cache; the prompt tail is
 *   billed at the ordinary input rate.
 * - `cachePrefix` on GPT-5.6 and later, prefix shorter than 1,024 estimated
 *   tokens: the same two messages, but NO breakpoint, still with mode
 *   "explicit". The guide: "When no explicit breakpoints are placed, the
 *   request does not use prompt caching or create cache writes." A prefix this
 *   short cannot be cached, and implicit mode would write the whole prompt at
 *   1.25× on every call, so this request is billed at the plain input rate.
 * - `cachePrefix` on older models: the same two messages, no breakpoint and
 *   no `prompt_cache_options` (explicit breakpoints are "Not supported"
 *   there). Their automatic caching can still reuse the developer message.
 */
function buildCacheSplit(options: { model: string; prompt: string; cachePrefix?: string }): CacheSplit {
  const { model, prompt, cachePrefix } = options;
  if (!cachePrefix) return { input: prompt };

  const supportsExplicit = isGpt56OrLater(model);
  const isLongEnough = estimateTokenCount(cachePrefix) >= OPENAI_MIN_CACHEABLE_PREFIX_TOKENS;
  const prefixBlock: CacheableInputText = {
    type: 'input_text',
    text: cachePrefix,
    ...(supportsExplicit && isLongEnough && { prompt_cache_breakpoint: { mode: 'explicit' } }),
  };

  return {
    input: [
      { role: 'developer', content: [prefixBlock] },
      { role: 'user', content: [{ type: 'input_text', text: prompt }] },
    ],
    ...(supportsExplicit && { promptCacheOptions: { mode: 'explicit' } }),
  };
}

/**
 * Builds the Responses API body for `createStructuredResponse` (stream and
 * parse paths). Key order matches 3.12 so the body without a prefix
 * serialises byte for byte as before. The prefix never goes into
 * `instructions`: "Top-level instructions cannot contain an explicit breakpoint."
 */
export function buildStructuredRequestBody(options: BuildStructuredRequestOptions): StructuredRequestBody {
  const { model, reasoningEffort, instructions, prompt, textFormat, tools, cachePrefix, promptCacheKey } = options;
  const split = buildCacheSplit({ model, prompt, cachePrefix });

  return {
    model,
    ...(reasoningEffort && { reasoning: { effort: reasoningEffort } }),
    instructions,
    input: split.input,
    text: {
      format: textFormat,
    },
    ...(tools && { tools }),
    ...(promptCacheKey && { prompt_cache_key: promptCacheKey }),
    ...(split.promptCacheOptions && { prompt_cache_options: split.promptCacheOptions }),
  };
}

/**
 * The one place that widens our body to an SDK parameter type. The SDK sends
 * the body object as JSON without stripping keys, so `prompt_cache_options`
 * and `prompt_cache_breakpoint` reach the API although the SDK types lack them.
 */
export function asSdkParams<P>(body: StructuredRequestBody): P {
  return body as unknown as P;
}

/** Responses API `usage` as sent on the wire, including fields the SDK types lack. */
export interface ResponsesUsageWire {
  input_tokens?: number | null;
  output_tokens?: number | null;
  input_tokens_details?: {
    cached_tokens?: number | null;
    cache_write_tokens?: number | null;
  } | null;
}

/**
 * Converts Responses API usage to the package usage object, with cost.
 * `cacheWriteTokens` is 0 when the API reports none; `cachedTokens` stays
 * undefined when absent, as in 3.12.
 */
export function toTokenUsage({ model, usage }: { model: string; usage: ResponsesUsageWire }): LlmTokenUsage {
  const promptTokens = usage.input_tokens ?? 0;
  const completionTokens = usage.output_tokens ?? 0;
  const cachedTokens = usage.input_tokens_details?.cached_tokens ?? undefined;
  const cacheWriteTokens = usage.input_tokens_details?.cache_write_tokens ?? 0;

  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    cachedTokens,
    cacheWriteTokens,
    model,
    cost: calculateModelUsageCost({ model, promptTokens, completionTokens, cachedTokens, cacheWriteTokens }),
  };
}
