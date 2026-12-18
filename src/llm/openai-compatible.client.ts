import { Agent } from 'undici';
import { CompletionResult, FinishReason, LlmClient } from './llm.client.js';
import { transportError } from './transport-error.js';

export type OpenAiCompatibleOptions = {
  baseUrl: string;
  apiKey: string;
  model: string;
  maxOutputTokens: number;
  timeoutMs: number;
};

/**
 * Client for any OpenAI-compatible `/chat/completions` endpoint.
 *
 * Serves both OpenAI and Ollama: they differ only in base URL, credentials and
 * model name, so a single adapter covers two providers instead of duplicating
 * transport code.
 */
export class OpenAiCompatibleClient implements LlmClient {
  private readonly dispatcher: Agent;

  /**
   * @param opts - Endpoint, credentials, model and generation limits.
   * @param opts.maxOutputTokens - Hard cap on generated tokens. Required in
   *   practice: without it a small local model may repeat indefinitely, and the
   *   request dies on a transport timeout instead of returning a usable signal.
   * @param opts.timeoutMs - Headers and body timeout. Node's default is 300s,
   *   which a cold model load can exceed; raised explicitly and configurably.
   */
  constructor(private readonly opts: OpenAiCompatibleOptions) {
    this.dispatcher = new Agent({
      headersTimeout: opts.timeoutMs,
      bodyTimeout: opts.timeoutMs
    });
  }

  /**
   * Requests one completion at temperature 0.
   *
   * Temperature is pinned because verdict quality is measured across runs.
   * Note that local models are still not perfectly reproducible even at 0
   * (quantization and batching), so small metric differences are treated as noise.
   *
   * A non-2xx response throws with the response body included: provider errors
   * are otherwise opaque, and the body is the only diagnostic available.
   * Missing content yields an empty string rather than a throw, letting the
   * caller degrade to an `uncertain` verdict instead of failing the pipeline.
   *
   * @param system - Instruction defining the rules and the output format.
   * @param user - Evidence payload: graph facts plus retrieved code.
   * @returns Text, finish reason and token usage; usage is null if the provider omits it.
   * @throws Error with status and body when the provider rejects the request.
   */
  async complete(system: string, user: string): Promise<CompletionResult> {
    let res: Response;

    try {
      res = await fetch(`${this.opts.baseUrl}/chat/completions`, {
        method: 'POST',
        dispatcher: this.dispatcher,
        headers: {
          'content-type': 'application/json',
          ...(this.opts.apiKey ? { authorization: `Bearer ${this.opts.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: this.opts.model,
          temperature: 0,
          max_tokens: this.opts.maxOutputTokens,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user }
          ]
        })
      } as RequestInit);
    } catch (err) {
      throw transportError(err, this.opts.baseUrl);
    }

    if (!res.ok) {
      throw new Error(`LLM ${res.status}: ${await res.text()}`);
    }

    const json = await res.json();
    const raw = json.choices?.[0]?.finish_reason ?? null;
    const reasoning = json.choices?.[0]?.message?.reasoning_content ?? '';

    return {
      text: json.choices?.[0]?.message?.content ?? '',
      finishReason: raw === 'length'
        ? FinishReason.Length
        : (raw === 'stop'
          ? FinishReason.Stop
          : FinishReason.Other),
      providerFinishReason: raw,
      usage: json.usage
        ? {
          promptTokens: json.usage.prompt_tokens,
          completionTokens: json.usage.completion_tokens
        }
        : null,
      reasoningChars: reasoning.length,
      reasoningPreview: reasoning.slice(0, 300),
      reasoningTail: reasoning.slice(-300)
    } as CompletionResult;
  }
}
