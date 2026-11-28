/**
 * OpenAI prompt cache: request shape (`cachePrefix`), cache-write usage and cost.
 *
 * The private OpenAI SDK instance is replaced with a fake that records every
 * request body and answers like the Responses API, on both the streaming
 * (default) and the parse (`stream: false`) path.
 */

import { describe, it, expect } from 'vitest';
import { z } from 'zod/v4';
import { zodTextFormat } from 'openai/helpers/zod';
import { OpenAIClient } from '../src/clients/openai-client';
import { OpenRouterClient } from '../src/clients/openrouter-client';
import { DEFAULT_SYSTEM_PROMPT } from '../src/models';
import type { ResponsesUsageWire } from '../src/clients/openai-request';

// ── fake SDK ─────────────────────────────────────────────────────────────────

const TestSchema = z.object({ answer: z.string() });
const RESPONSE_JSON = '{"answer":"42"}';
const PROMPT = 'Who wins on Saturday?';
const LONG_PREFIX = 'Fixed league context. '.repeat(250); // 5,500 chars ≈ 1,375 tokens
const SHORT_PREFIX = 'Fixed league context. '.repeat(20); // 440 chars ≈ 110 tokens

type Mode = 'stream' | 'parse';

interface FakeOpenAI {
  responses: {
    stream: (body: Record<string, unknown>) => AsyncIterable<unknown>;
    parse: (body: Record<string, unknown>) => Promise<unknown>;
  };
}

function installFakeSdk(client: OpenAIClient, usage: ResponsesUsageWire): Record<string, unknown>[] {
  const captured: Record<string, unknown>[] = [];
  const fake: FakeOpenAI = {
    responses: {
      stream: (body) => {
        captured.push(body);
        return (async function* () {
          yield { type: 'response.output_text.delta', delta: RESPONSE_JSON };
          yield { type: 'response.completed', response: { usage } };
        })();
      },
      parse: async (body) => {
        captured.push(body);
        return { usage, output_parsed: JSON.parse(RESPONSE_JSON) };
      },
    },
  };
  (client as unknown as { openai: FakeOpenAI }).openai = fake;
  return captured;
}

function makeClient(model: string): OpenAIClient {
  return new OpenAIClient({ apiKey: 'test-key', model: model as never, debug: false });
}

const PLAIN_USAGE: ResponsesUsageWire = { input_tokens: 100, output_tokens: 10, input_tokens_details: { cached_tokens: 0 } };

async function captureBody(options: {
  model: string;
  mode: Mode;
  cachePrefix?: string;
  promptCacheKey?: string;
}): Promise<Record<string, unknown>> {
  const client = makeClient(options.model);
  const captured = installFakeSdk(client, PLAIN_USAGE);
  await client.createStructuredResponse({
    prompt: PROMPT,
    schema: TestSchema,
    stream: options.mode === 'stream',
    cachePrefix: options.cachePrefix,
    promptCacheKey: options.promptCacheKey,
  });
  const [body] = captured;
  if (!body) throw new Error('the SDK was never called');
  return body;
}

/** The body exactly as 3.12.0 built it inline in openai-client.ts. */
function legacyBody(
  model: string,
  { reasoningEffort, tools, effectiveFormatGuidance }: { reasoningEffort?: string; tools?: unknown[]; effectiveFormatGuidance?: string } = {},
): Record<string, unknown> {
  const textFormat = zodTextFormat(TestSchema, 'structuredResponse');
  return {
    model,
    ...(reasoningEffort && { reasoning: { effort: reasoningEffort } }),
    instructions:
      DEFAULT_SYSTEM_PROMPT +
      '\n\nRespond with valid data matching the provided schema.' +
      (effectiveFormatGuidance ? `\n\n${effectiveFormatGuidance}` : ''),
    input: PROMPT,
    text: {
      format: textFormat,
    },
    ...(tools && { tools }),
  };
}

const MODES: Mode[] = ['stream', 'parse'];

// ── request body without cachePrefix: unchanged ──────────────────────────────

describe('request body without cachePrefix', () => {
  it.each(MODES)('%s: serialises byte for byte as 3.12.0', async (mode) => {
    const body = await captureBody({ model: 'gpt-5.6-luna', mode });
    expect(JSON.stringify(body)).toBe(JSON.stringify(legacyBody('gpt-5.6-luna')));
  });

  it.each(MODES)('%s: an empty cachePrefix is treated as unset', async (mode) => {
    const body = await captureBody({ model: 'gpt-5.6-luna', mode, cachePrefix: '' });
    expect(JSON.stringify(body)).toBe(JSON.stringify(legacyBody('gpt-5.6-luna')));
  });

  it.each(MODES)('%s: promptCacheKey alone adds only prompt_cache_key', async (mode) => {
    const body = await captureBody({ model: 'gpt-5.6-luna', mode, promptCacheKey: 'delphi-preview-v1' });
    expect(body).toEqual({ ...legacyBody('gpt-5.6-luna'), prompt_cache_key: 'delphi-preview-v1' });
    expect(body.input).toBe(PROMPT);
    expect(body).not.toHaveProperty('prompt_cache_options');
  });
});

// ── request body with cachePrefix ────────────────────────────────────────────

describe('request body with a cachePrefix of 1,024+ tokens on GPT-5.6+', () => {
  it.each(MODES)('%s: developer prefix with explicit breakpoint, then user prompt', async (mode) => {
    const body = await captureBody({ model: 'gpt-5.6-luna', mode, cachePrefix: LONG_PREFIX });

    expect(body.input).toEqual([
      {
        role: 'developer',
        content: [{ type: 'input_text', text: LONG_PREFIX, prompt_cache_breakpoint: { mode: 'explicit' } }],
      },
      { role: 'user', content: [{ type: 'input_text', text: PROMPT }] },
    ]);
    expect(body.prompt_cache_options).toEqual({ mode: 'explicit' });
  });

  it('keeps instructions unchanged; the prefix is not put into instructions', async () => {
    const body = await captureBody({ model: 'gpt-5.6-luna', mode: 'stream', cachePrefix: LONG_PREFIX });
    expect(body.instructions).toBe(legacyBody('gpt-5.6-luna').instructions);
    expect(String(body.instructions)).not.toContain('Fixed league context');
  });

  it('works for GPT-6 ids', async () => {
    const body = await captureBody({ model: 'gpt-6.2-sol', mode: 'parse', cachePrefix: LONG_PREFIX });
    expect(body.prompt_cache_options).toEqual({ mode: 'explicit' });
  });
});

describe('short-prefix guard', () => {
  it.each(MODES)('%s: under 1,024 tokens, split but no breakpoint, explicit mode (no cache writes)', async (mode) => {
    const body = await captureBody({ model: 'gpt-5.6-luna', mode, cachePrefix: SHORT_PREFIX });

    expect(body.input).toEqual([
      { role: 'developer', content: [{ type: 'input_text', text: SHORT_PREFIX }] },
      { role: 'user', content: [{ type: 'input_text', text: PROMPT }] },
    ]);
    expect(body.prompt_cache_options).toEqual({ mode: 'explicit' });
  });

  it('the boundary is 1,024 estimated tokens (4,096 chars)', async () => {
    const atLimit = await captureBody({ model: 'gpt-5.6-luna', mode: 'parse', cachePrefix: 'x'.repeat(4096) });
    const below = await captureBody({ model: 'gpt-5.6-luna', mode: 'parse', cachePrefix: 'x'.repeat(4092) });
    const firstBlock = (body: Record<string, unknown>): unknown =>
      (body.input as { content: Record<string, unknown>[] }[])[0]?.content[0];

    expect(firstBlock(atLimit)).toHaveProperty('prompt_cache_breakpoint');
    expect(firstBlock(below)).not.toHaveProperty('prompt_cache_breakpoint');
  });
});

describe('cachePrefix on models before GPT-5.6', () => {
  it.each(['gpt-5.5', 'gpt-5.4-mini', 'gpt-4o-mini'])('%s: split, no breakpoint, no prompt_cache_options', async (model) => {
    const body = await captureBody({ model, mode: 'stream', cachePrefix: LONG_PREFIX });

    expect(body.input).toEqual([
      { role: 'developer', content: [{ type: 'input_text', text: LONG_PREFIX }] },
      { role: 'user', content: [{ type: 'input_text', text: PROMPT }] },
    ]);
    expect(body).not.toHaveProperty('prompt_cache_options');
  });
});

// ── usage parsing ────────────────────────────────────────────────────────────

async function usageFor(mode: Mode, usage: ResponsesUsageWire): Promise<OpenAIClient['lastUsage']> {
  const client = makeClient('gpt-5.6-luna');
  installFakeSdk(client, usage);
  await client.createStructuredResponse({ prompt: PROMPT, schema: TestSchema, stream: mode === 'stream' });
  return client.lastUsage;
}

describe('usage with cache_write_tokens', () => {
  it.each(MODES)('%s: reports reads and writes and prices writes at 1.25x', async (mode) => {
    // Doc example "Request 2": 15,000 input, 12,000 cached, 3,000 written.
    const usage = await usageFor(mode, {
      input_tokens: 15_000,
      output_tokens: 1_000,
      input_tokens_details: { cached_tokens: 12_000, cache_write_tokens: 3_000 },
    });

    expect(usage).toMatchObject({
      promptTokens: 15_000,
      completionTokens: 1_000,
      totalTokens: 16_000,
      cachedTokens: 12_000,
      cacheWriteTokens: 3_000,
      model: 'gpt-5.6-luna',
    });
    // gpt-5.6-luna: input 1/M, cached 0.1/M, output 6/M, write 1.25/M
    expect(usage?.cost?.input).toBeCloseTo(0, 10);
    expect(usage?.cost?.cachedInput).toBeCloseTo(0.0012, 10);
    expect(usage?.cost?.cacheWrite).toBeCloseTo(0.00375, 10);
    expect(usage?.cost?.output).toBeCloseTo(0.006, 10);
    expect(usage?.cost?.total).toBeCloseTo(0.01095, 10);
  });

  it.each(MODES)('%s: cacheWriteTokens is 0 when the API sends no such field', async (mode) => {
    const usage = await usageFor(mode, PLAIN_USAGE);
    expect(usage?.cacheWriteTokens).toBe(0);
    expect(usage?.cachedTokens).toBe(0);
    expect(usage?.cost?.cacheWrite).toBe(0);
    expect(usage?.cost?.total).toBeCloseTo((100 / 1e6) * 1 + (10 / 1e6) * 6, 12);
  });

  it.each(MODES)('%s: cachedTokens stays undefined when input_tokens_details is absent', async (mode) => {
    const usage = await usageFor(mode, { input_tokens: 100, output_tokens: 10 });
    expect(usage?.cachedTokens).toBeUndefined();
    expect(usage?.cacheWriteTokens).toBe(0);
  });
});

describe('createStreamingResponse usage', () => {
  it('final chunk carries cachedTokens and cacheWriteTokens', async () => {
    const client = makeClient('gpt-5.6-luna');
    installFakeSdk(client, {
      input_tokens: 2_000,
      output_tokens: 5,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 1_500 },
    });

    const chunks = [];
    for await (const chunk of client.createStreamingResponse(PROMPT)) chunks.push(chunk);

    expect(chunks.at(-1)?.usage).toEqual({
      promptTokens: 2_000,
      completionTokens: 5,
      totalTokens: 2_005,
      cachedTokens: 0,
      cacheWriteTokens: 1_500,
    });
  });
});

// ── other providers keep the prefix text ─────────────────────────────────────

describe('cachePrefix on the OpenRouter client', () => {
  it('sends cachePrefix and prompt joined as one user message', async () => {
    const captured: Record<string, unknown>[] = [];
    const client = new OpenRouterClient({ apiKey: 'test-key', model: 'openai/gpt-4o' });
    (client as unknown as { client: unknown }).client = {
      chat: {
        send: async ({ chatRequest }: { chatRequest: Record<string, unknown> }) => {
          captured.push(chatRequest);
          return {
            choices: [{ message: { content: RESPONSE_JSON }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          };
        },
      },
    };

    await client.createStructuredResponse({ prompt: PROMPT, schema: TestSchema, stream: false, cachePrefix: 'PREFIX' });

    const messages = captured[0]?.messages as { role: string; content: string }[];
    expect(messages.find((m) => m.role === 'user')?.content).toBe(`PREFIX\n\n${PROMPT}`);
  });
});
