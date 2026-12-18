import { Agent } from 'undici';
import { CompletionResult, FinishReason, LlmClient } from './llm.client.js';
import { transportError } from './transport-error.js';

export type AnthropicOptions = {
  baseUrl: string;
  apiKey: string;
  model: string;
  maxOutputTokens: number;
  timeoutMs: number;
};

/**
 * Client for the Anthropic Messages API.
 *
 * A separate adapter is required because the shape differs from OpenAI: the endpoint
 * is `/messages`, `system` is a top-level field, `max_tokens` is mandatory, the version
 * header is required, and thinking arrives as content blocks rather than a side field.
 */
export class AnthropicClient implements LlmClient {
  private readonly dispatcher: Agent;

  /**
   * @param opts - Endpoint, credentials, model and generation limits.
   * @param opts.baseUrl - API root including the version segment.
   * @param opts.maxOutputTokens - Hard cap; also bounds extended thinking, which shares the same budget as the answer.
   * @param opts.timeoutMs - Headers and body timeout; one Agent is reused for pooling.
   */
  constructor(private readonly opts: AnthropicOptions) {
    this.dispatcher = new Agent({
      headersTimeout: opts.timeoutMs,
      bodyTimeout: opts.timeoutMs
    });
  }

  /**
   * Requests one completion at temperature 0.
   *
   * Text and thinking blocks are separated by type: thinking is the model's
   * deliberation, not its answer, and must never be parsed as the verdict.
   * `stop_reason` is normalized here so callers do not branch on vendor vocabularies.
   *
   * @param system - Instruction defining the rules and the output format.
   * @param user - Evidence payload: contract facts plus retrieved code.
   * @returns Text, normalized finish reason, reasoning diagnostics and token usage.
   * @throws Error with an actionable message on transport failure, or with status and 
   * body when the provider rejects the request.
   */
  async complete(system: string, user: string): Promise<CompletionResult> {
    let res: Response;
    try {
      res = await fetch(`${this.opts.baseUrl}/messages`, {
        method: 'POST',
        dispatcher: this.dispatcher,
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.opts.apiKey,
          'anthropic-version': '2026-10-21'
        },
        body: JSON.stringify({
          model: this.opts.model,
          max_tokens: this.opts.maxOutputTokens,
          temperature: 0,
          system,
          messages: [{ role: 'user', content: user }]
        })
      } as RequestInit);
    } catch (err) {
      throw transportError(err, this.opts.baseUrl);
    }

    if (!res.ok) {
      throw new Error(`LLM ${res.status}: ${await res.text()}`);
    }

    const json = await res.json();
    const blocks: any[] = json.content ?? [];
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
    const reasoning = blocks.filter((b) => b.type === 'thinking').map((b) => b.thinking ?? '').join('');
    const raw = json.stop_reason ?? null;

    return {
      text,
      finishReason: raw === 'max_tokens'
        ? FinishReason.Length
        : raw === 'end_turn' || raw === 'stop_sequence'
          ? FinishReason.Stop
          : FinishReason.Other,
      providerFinishReason: raw,
      usage: json.usage
        ? { promptTokens: json.usage.input_tokens, completionTokens: json.usage.output_tokens }
        : null,
      reasoningChars: reasoning.length,
      reasoningPreview: reasoning.slice(0, 300),
      reasoningTail: reasoning.slice(-300)
    } as CompletionResult;
  }
}
