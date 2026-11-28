import { z } from 'zod/v4';

/**
 * Normalized reasoning effort levels shared across providers.
 *
 * `'none'` means "turn reasoning off" — providers that support it receive an
 * explicit off signal; providers whose reasoning is opt-in simply stay off.
 * Leaving the value `undefined` means "don't send any reasoning preference"
 * and preserves each provider's own default behaviour.
 */
export type ReasoningEffortLevel = 'none' | 'low' | 'medium' | 'high';

/**
 * Base configuration for all LLM clients
 */
export interface BaseLlmClientConfig {
  /**
   * API key for the provider
   */
  apiKey: string;

  /**
   * The model to use
   */
  model: string;

  /**
   * Debug logging configuration
   * - If true: always log debug messages
   * - If false: never log debug messages
   * - If undefined: auto-detect based on NODE_ENV (enabled in development)
   */
  debug?: boolean;

  /**
   * Request timeout in milliseconds
   * - Default: 120000 (120 seconds / 2 minutes)
   * - Maximum recommended: 600000 (10 minutes)
   * - Set to 0 to disable timeout (not recommended)
   */
  timeout?: number;

  /**
   * Maximum number of retries for failed requests
   * - Default: 2
   * - Set to 0 to disable retries
   */
  maxRetries?: number;
}

/**
 * Options for batch processing
 */
export interface BatchProcessOptions<T, R> {
  /**
   * The items to process
   */
  items: T[];

  /**
   * The function to process each batch
   */
  processFn: (batch: T[]) => Promise<R[]>;

  /**
   * The size of each batch (default: 5)
   */
  batchSize?: number;
}

/**
 * Streaming chunk from an LLM response
 */
export interface StreamChunk {
  /**
   * The text content of this chunk
   */
  text: string;

  /**
   * Whether this is the final chunk
   */
  isComplete: boolean;

  /**
   * Accumulated text so far (including this chunk)
   */
  accumulatedText?: string;

  /**
   * Optional usage information (only present in final chunk for some providers)
   */
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    /** Billed cache reads (OpenAI only, when reported) */
    cachedTokens?: number;
    /** Cache-write tokens (OpenAI only; 0 when the API reports none) */
    cacheWriteTokens?: number;
  };

  /**
   * The finish reason from the API (only present in final chunk)
   * Common values: 'stop' (normal), 'length' (truncated), 'content_filter'
   */
  finishReason?: string;
}

/**
 * Cost breakdown for an LLM API call.
 */
export interface LlmUsageCost {
  /** Cost for non-cached input tokens */
  input: number;
  /** Cost for output/completion tokens */
  output: number;
  /** Cost for cached input tokens (reduced rate) */
  cachedInput: number;
  /**
   * Cost for cache-write input tokens. Always set by this package since 3.15;
   * optional so objects built by callers before 3.15 still typecheck.
   */
  cacheWrite?: number;
  /** Total cost: input + cachedInput + cacheWrite + output */
  total: number;
}

/**
 * Token usage data from an LLM API call.
 */
export interface LlmTokenUsage {
  /** All input tokens, including cached reads and cache writes */
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Billed cache reads. OpenAI: excludes tokens charged as writes. */
  cachedTokens?: number;
  /**
   * Cache-write tokens (OpenAI `input_tokens_details.cache_write_tokens`).
   * The OpenAI client always sets it, 0 when absent. Other clients leave it unset.
   */
  cacheWriteTokens?: number;
  /** The model ID used for this call */
  model: string;
  /** Calculated cost breakdown, or null if model not in pricing table */
  cost: LlmUsageCost | null;
}

/**
 * Unified interface that all LLM clients must implement
 * This ensures consistent API across different providers
 */
export interface LlmClientInterface {
  /**
   * Token usage from the most recent createStructuredResponse call.
   * Reset to null before each call, populated after successful completion.
   */
  readonly lastUsage: LlmTokenUsage | null;

  /**
   * Validates that the client is properly configured
   * @returns true if valid, throws an error with details if not
   */
  validateConfiguration(): boolean;

  /**
   * Creates a raw response from the provider's API and returns the text content
   * This is a simple, stateless method that extracts text automatically
   *
   * @param prompt The prompt to send to the model
   * @param options Optional configuration
   * @param options.timeout Request timeout in milliseconds (overrides client default)
   * @returns The text content as a string
   */
  createResponse(prompt: string, options?: { timeout?: number }): Promise<string>;

  /**
   * Creates a raw response from the provider's API and returns the full response object
   * Use this when you need access to metadata like usage stats, finish reason, etc.
   *
   * @param prompt The prompt to send to the model
   * @param options Optional configuration
   * @param options.timeout Request timeout in milliseconds (overrides client default)
   * @returns The raw response object from the provider
   */
  createRawResponse(prompt: string, options?: { timeout?: number }): Promise<unknown>;

  /**
   * Creates a streaming response from the provider's API
   * Returns an async iterator that yields chunks of text as they arrive
   *
   * @param prompt The prompt to send to the model
   * @param options Optional configuration
   * @param options.timeout Request timeout in milliseconds (overrides client default)
   * @returns An async iterable of stream chunks
   */
  createStreamingResponse(prompt: string, options?: { timeout?: number }): AsyncIterable<StreamChunk>;

  /**
   * Creates a structured response using the provider's API with Zod schema validation
   * Includes built-in retry logic, execution time tracking, and error handling
   *
   * @param options.prompt The prompt to send to the model
   * @param options.schema The Zod schema to validate the response against
   * @param options.formatGuidance Optional guidance for formatting the response
   * @param options.reasoningEffort Normalized reasoning effort level ('none' | 'low' | 'medium' | 'high').
   *   Omit to leave the provider default untouched; pass 'none' to turn reasoning off.
   * @param options.maxAttempts Maximum number of retry attempts (default: 3)
   * @param options.logExecutionTime Whether to log execution time warnings (default: false)
   * @param options.responseInstructions Additional instructions to append to the prompt (deprecated, use formatGuidance)
   * @param options.useWebSearch Whether to enable web search for this request (default: false)
   * @param options.stream Whether to use streaming for the generation phase (default: true)
   * @param options.timeout Request timeout in milliseconds (overrides client default)
   * @param options.cachePrefix Optional fixed text that comes before `prompt` and stays the
   *   same across calls. OpenAI sends it as its own developer message with an explicit
   *   cache breakpoint, so later calls read it from the cache. Other providers receive
   *   `cachePrefix + "\n\n" + prompt` as one prompt.
   * @param options.promptCacheKey Optional OpenAI `prompt_cache_key` (cache routing and
   *   separate cache accounting). Ignored by other providers.
   */
  createStructuredResponse<T extends z.ZodType>(options: {
    prompt: string;
    schema: T;
    formatGuidance?: string;
    reasoningEffort?: ReasoningEffortLevel;
    maxAttempts?: number;
    logExecutionTime?: boolean;
    responseInstructions?: string;
    useWebSearch?: boolean;
    stream?: boolean;
    timeout?: number;
    cachePrefix?: string;
    promptCacheKey?: string;
  }): Promise<z.infer<T>>;

  /**
   * Process a batch of items with parallel processing
   */
  processBatchWithLLM<T, R>(options: BatchProcessOptions<T, R>): Promise<R[]>;

  /**
   * Generates an embedding vector for the provided text
   */
  generateEmbedding(value: string): Promise<number[]>;
}
