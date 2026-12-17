import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { LlmClient } from '../llm/llm.client.js';
import { FinishReason } from "../llm/llm.client.js";
import { LLM } from "../llm/llm.module.js";
import { ClientCorpusService } from "./client-corpus.service.js";
import { detectStackHints } from "./stack-hints.js";
import { parseVerdict } from "./verdict.parser.js";
import { buildPrompt } from "./verdict.prompt.js";
import { VerdictStatus } from "./verdict.schema.js";
import { validateVerdict } from "./verdict.validator.js";

@Injectable()
export class VerdictService {
  constructor(
    private readonly corpus: ClientCorpusService,
    @Inject(LLM) private readonly llm: LlmClient,
    private readonly config: ConfigService
  ) { }

  /**
   * Produces a validated verdict for one contract change.
   *
   * Pipeline: retrieve and pack context, prompt the model, parse, then validate
   * every citation against the retrieved evidence.
   *
   * Three guards run on top of the validator, and each is reported separately
   * because they call for different fixes: an exhausted output budget with empty
   * content means a reasoning model never reached its answer; a prompt near the
   * window limit means evidence may have been truncated at the front; an
   * unparseable payload means the format was not respected. Any of them forces
   * `uncertain`, since a confident verdict built on invisible or absent evidence
   * is the failure this tool exists to prevent.
   *
   * Reasoning traces are surfaced as diagnostics only and never parsed as the
   * verdict: they are the model's deliberation, not its answer.
   *
   * @param runId - Index run identifying the snapshot; corpus and graph share it.
   * @param query - Identifiers affected by the change, e.g. a removed property name.
   * @param facts - Contract diff from static analysis; treated as ground truth.
   * @returns Validation report, raw output, reasoning diagnostics, finish reason and usage.
   */
  async verdictFor(runId: number, query: string, facts: string) {
    const files = await this.corpus.listFiles(runId);
    const ctx = await this.corpus.buildContext(runId, query);
    const { system, user } = buildPrompt(facts, ctx.chunks, detectStackHints(files));

    const completion = await this.llm.complete(system, user);
    const parsed = parseVerdict(completion.text);

    const contextTokens = Number(this.config.getOrThrow('LLM_CONTEXT_TOKENS'));
    const reserve = Number(this.config.getOrThrow('LLM_OUTPUT_RESERVE'));
    const nearWindowLimit = completion.usage !== null
      && completion.usage.promptTokens >= contextTokens - reserve;

    const reasons: string[] = [];

    if (completion.finishReason === FinishReason.Length) {
      reasons.push(completion.text.trim() === ''
        ? 'Output budget exhausted before an answer was produced'
        : 'Answer truncated by the output budget');
    }

    if (nearWindowLimit) {
      reasons.push('Prompt nearly filled the context window');
    }

    if (!parsed) {
      reasons.push('Model output not parseable');
    }

    const diagnostics = {
      raw: completion.text,
      finishReason: completion.finishReason,
      providerFinishReason: completion.providerFinishReason,
      reasoningChars: completion.reasoningChars,
      reasoningPreview: completion.reasoningPreview,
      reasoningTail: completion.reasoningTail,
      usage: completion.usage,
      chars: ctx.chars,
      budget: ctx.budget
    };

    if (reasons.length) {
      return {
        verdict: {
          status: VerdictStatus.Uncertain,
          claims: [],
          missingEvidence: reasons
        },
        ...diagnostics
      };
    }

    const graphFiles = await this.corpus.graphFiles(runId);
    const report = validateVerdict(parsed!, { chunks: ctx.chunks, dropped: ctx.dropped, graphFiles, terms: ctx.terms });

    return { ...report, ...diagnostics };
  }
}
