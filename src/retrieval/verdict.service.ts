import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { LlmClient } from '../llm/llm.client.js';
import { FinishReason } from "../llm/llm.client.js";
import { LLM } from "../llm/llm.module.js";
import { ClientCorpusService } from "./client-corpus.service.js";
import { parseTerms } from "./context-builder.js";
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
   * `affected` and `anchors` are separate because they play different roles:
   * affected identifiers must each be adjudicated, while anchors only widen
   * retrieval so that declarations proving absence reach the context. Feeding
   * anchors into the coverage check demanded claims about the schema itself,
   * which the model rightly did not produce.
   *
   * @param runId - Index run identifying the snapshot; corpus and graph share it.
   * @param affected - Identifiers changed by the diff; each must be adjudicated.
   * @param anchors - Extra retrieval terms, typically the schema name; not required in claims.
   * @param facts - Contract diff plus producer semantics, treated as ground truth.
   * @returns Validation report, raw output, reasoning diagnostics, finish reason and usage.
   */
  async verdictFor(runId: number, affected: string[], anchors: string[], facts: string) {
    const files = await this.corpus.listFiles(runId);
    const affectedTerms = parseTerms(affected.join(' '));
    const anchorTerms = parseTerms(anchors.join(' '));
    const query = [...affectedTerms, ...anchorTerms].join(' ');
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
    const report = validateVerdict(parsed!, { chunks: ctx.chunks, dropped: ctx.dropped, graphFiles, terms: affectedTerms });

    return { ...report, ...diagnostics };
  }
}
