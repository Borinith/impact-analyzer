import { CompletionResult, FinishReason, LlmClient } from './llm.client.js';

/**
 * Client for the Anthropic Messages API.
 *
 * A separate adapter is required because the shape differs from OpenAI:
 * the endpoint is `/messages`, `system` is a top-level field rather than a
 * message role, `max_tokens` is mandatory and the version header is required.
 */
export class AnthropicClient implements LlmClient {
  /**
   * @param apiKey - Anthropic API key, sent as `x-api-key` rather than a bearer token.
   * @param model - Model identifier exactly as Anthropic names it.
   */
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly maxOutputTokens: number
  ) { }

  /**
   * Requests one completion at temperature 0.
   *
   * The response carries an array of content blocks, so text blocks are
   * concatenated; non-text blocks contribute nothing. `max_tokens` is required
   * by the API and sized to fit a verdict with several cited claims.
   *
   * @param system - Instruction defining the rules and the output format.
   * @param user - Evidence payload: graph facts plus retrieved code.
   * @returns Text, finish reason and token usage; usage is null if the provider omits it.
   * @throws Error with status and body when the provider rejects the request.
   */
  async complete(system: string, user: string): Promise<CompletionResult> {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2026-10-21'
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: this.maxOutputTokens,
        temperature: 0,
        system,
        messages: [{ role: 'user', content: user }]
      })
    });

    if (!res.ok) {
      throw new Error(`LLM ${res.status}: ${await res.text()}`);
    }

    const json = await res.json();
    const raw = json.stop_reason ?? null;
    const reasoning = json.choices?.[0]?.message?.reasoning_content ?? '';

    return {
      text: (json.content ?? []).map((b: any) => b.text ?? '').join(''),
      finishReason: raw === 'max_tokens'
        ? FinishReason.Length
        : (raw === 'end_turn' || raw === 'stop_sequence'
          ? FinishReason.Stop
          : FinishReason.Other),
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
