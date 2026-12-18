import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AnthropicClient } from './anthropic.client.js';
import { LlmClient } from './llm.client.js';
import { OpenAiCompatibleClient } from './openai-compatible.client.js';

/** Injection token for the configured {@link LlmClient}. */
export const LLM = Symbol('LLM');

/**
 * Provides the configured LLM client to the whole application.
 *
 * Global for consistency with the DB and GitHub modules, so feature modules
 * inject `LLM` without importing this module explicitly.
 */
@Global()
@Module({
  providers: [
    {
      provide: LLM,
      inject: [ConfigService],
      /**
       * Selects the transport adapter from configuration.
       *
       * The discriminator is the API format, not the vendor: OpenAI, Ollama and
       * Atomic Chat all speak the same protocol and differ only in base URL and
       * credentials. Keeping vendor names out of the code means adding a compatible
       * endpoint requires no code change.
       *
       * Base URL, model and format are required and fail at boot when absent. The API
       * key is optional because local servers authenticate nothing; a remote provider
       * without a key will answer 401 on the first call, and the client surfaces the
       * response body, so the cause stays visible.
       *
       * @param config - Application configuration source.
       * @returns Client for the configured API format and endpoint.
       * @throws Error at startup if `LLM_API`, `LLM_BASE_URL` or `LLM_MODEL` is absent; or
       * the APIs are not compatible with OpenAI or Anthropic.
       */
      useFactory: (config: ConfigService): LlmClient => {
        const api = config.getOrThrow<string>('LLM_API');
        const model = config.getOrThrow<string>('LLM_MODEL');
        const baseUrl = config.getOrThrow<string>('LLM_BASE_URL');
        const apiKey = config.get<string>('LLM_API_KEY') ?? '';

        if (api === 'openai-compatible') {
          return new OpenAiCompatibleClient({
            baseUrl,
            apiKey,
            model,
            maxOutputTokens: Number(config.getOrThrow('LLM_OUTPUT_RESERVE')),
            timeoutMs: Number(config.getOrThrow('LLM_TIMEOUT_MS'))
          });
        }
        else if (api === 'anthropic') {
          return new AnthropicClient({
            baseUrl,
            apiKey,
            model,
            maxOutputTokens: Number(config.getOrThrow('LLM_OUTPUT_RESERVE')),
            timeoutMs: Number(config.getOrThrow('LLM_TIMEOUT_MS'))
          });
        }
        else {
          throw new Error('APIs must be compatible with OpenAI or Anthropic');
        }
      }
    }
  ],
  exports: [LLM]
})
export class LlmModule { }
