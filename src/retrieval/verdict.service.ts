import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ContractChange } from "../graph/contract-change.js";
import type { LlmClient } from '../llm/llm.client.js';
import { FinishReason } from "../llm/llm.client.js";
import { LLM } from "../llm/llm.module.js";
import { ClientCorpusService } from "./client-corpus.service.js";
import { parseTerms } from "./context-builder.js";
import { ProducerSemantics } from "./producer-semantics.js";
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
    private readonly config: ConfigService,
    private readonly semantics: ProducerSemantics
  ) { }

  /**
   * Produces a validated verdict for one adjudicable contract change.
   *
   * Pipeline: retrieve and pack consumer code, prompt the model, parse its answer, then
   * validate every citation against the retrieved evidence.
   *
   * The schema name and the affected identifiers play different roles and are kept apart:
   * the schema widens retrieval so declarations proving absence reach the context, while
   * only the affected identifiers must be adjudicated. Feeding the anchor into the coverage
   * check demanded claims about the schema itself, which the model rightly did not produce.
   *
   * Three guards run on top of the validator, each reported separately because they call for
   * different fixes: an exhausted output budget with empty content means a reasoning model
   * never reached its answer; a prompt near the window limit means evidence may have been
   * truncated at the front; an unparseable payload means the format was not respected. Any
   * of them forces `uncertain`, since a confident verdict built on invisible or absent
   * evidence is the failure this tool exists to prevent.
   *
   * Reasoning traces are surfaced as diagnostics only and never parsed as the verdict: they
   * are the model's deliberation, not its answer.
   *
   * @param runId - Index run identifying the snapshot; corpus and graph share it so a verdict never mixes commits.
   * @param change - Adjudicable unit from the diff mapper. Its `schema` is the retrieval
   * anchor, its `affected` list the coverage requirement, its `facts` describe only what is
   * new, and its `standing` carries producer behavior unchanged by this diff.
   * @returns Validation report (verdict, rejected claims, hallucinated and off-target
   * citations, citation precision, client-grounded claim count, uncovered identifiers,
   * forced-uncertainty reason) plus diagnostics: raw output, normalized and provider finish
   * reasons, reasoning size and excerpts, token usage, context size and budget.
   * @throws NotFoundException if the run does not exist.
   * @throws Error with an actionable message on LLM transport failure, or with status and
   * body when the provider rejects the request.
   */
  async verdictFor(runId: number, change: ContractChange) {
    if (!change?.schema || !change.affected?.length || !change.facts) {
      throw new BadRequestException('change requires schema, a non-empty affected list and facts');
    }

    const affectedTerms = parseTerms(change.affected.join(' '));

    if (!affectedTerms.length) {
      throw new BadRequestException('affected contains no usable identifier after sanitization');
    }

    const standing = change.standing?.length
      ? change.standing
      : this.semantics.forRepo(await this.corpus.runRepo(runId));

    const effective: ContractChange = { ...change, standing };

    const files = await this.corpus.listFiles(runId);
    const query = [...affectedTerms, effective.schema].join(' ');
    const ctx = await this.corpus.buildContext(runId, query);
    const root = this.config.getOrThrow<string>('CLIENT_ROOT');
    const { system, user } = buildPrompt(effective, ctx.chunks, detectStackHints(files), root);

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
        rejected: [],
        hallucinatedCitations: [],
        resolvedCitations: [],
        offTargetCitations: [],
        citationPrecision: null,
        clientGroundedClaims: 0,
        uncoveredTerms: [],
        forcedUncertain: reasons[0],
        ...diagnostics
      };
    }

    const graphFiles = await this.corpus.graphFiles(runId);
    const report = validateVerdict(parsed!, {
      chunks: ctx.chunks,
      dropped: ctx.dropped,
      graphFiles,
      terms: affectedTerms,
      root
    });

    return { ...report, ...diagnostics };
  }
}
