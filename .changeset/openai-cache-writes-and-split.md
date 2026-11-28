---
"@sprqvntrs/llm": minor
---

feat(llm): report and price OpenAI cache writes, and add an opt-in cache split

- Usage: the OpenAI client reads `usage.input_tokens_details.cache_write_tokens` on the stream, parse and `createStreamingResponse` paths. `LlmTokenUsage.cacheWriteTokens` is 0 when the API reports none; the final `StreamChunk.usage` also carries `cachedTokens` and `cacheWriteTokens`.
- Pricing: `cost.cacheWrite` prices writes at 1.25x the input rate for GPT-5.6 and later (1.0x for other models), or at a per-model `cacheWriteInputPerMillion`. The formula is exported as `computeUsageCost` (bring your own price table) and `calculateModelUsageCost` (package table). The positional `calculateUsageCost` is unchanged.
- `createStructuredResponse` accepts `cachePrefix` and `promptCacheKey`. With `cachePrefix`, OpenAI receives a `developer` message holding the prefix with an explicit cache breakpoint, then a `user` message holding the prompt, and `prompt_cache_options: { mode: 'explicit' }`. A prefix under about 1,024 tokens gets no breakpoint (no cache writes). Anthropic and OpenRouter receive the prefix joined in front of the prompt. Without `cachePrefix` the request body is unchanged.
