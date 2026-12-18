export type CompletionUsage = {
  promptTokens: number;
  completionTokens: number;
};

/**
 * Provider-independent reason a completion stopped.
 */
export enum FinishReason {
  Stop = 'stop',
  Length = 'length',
  Other = 'other'
}

/**
 * Raw completion plus the metadata needed to detect truncation.
 */
export type CompletionResult = {
  text: string;
  finishReason: FinishReason;
  providerFinishReason: string | null;
  usage: CompletionUsage | null;
  /** Length of the reasoning trace, if the model produced one. Diagnostic only. */
  reasoningChars: number;
  /** First 300 characters of the reasoning trace, for inspecting loops. */
  reasoningPreview: string;
  /** Last 300 characters of the reasoning trace. Shows whether the model was
   *  converging on an answer or repeating itself when the budget ran out. */
  reasoningTail: string;
};

/**
 * Provider-agnostic contract for a single-turn completion.
 *
 * Implementations should pin sampling to deterministic settings where the
 * provider allows it: verdict measurements are compared across runs, and
 * sampling noise would be indistinguishable from a prompt improvement.
 */
export interface LlmClient {
  /**
   * Sends a system instruction plus one user message and returns raw text.
   *
   * Returns unparsed output on purpose. Parsing and validation belong to the
   * caller, so a malformed response can be inspected and reported instead of
   * being swallowed inside the transport layer.
   *
   * @param system - Instruction defining the rules and the output format.
   * @param user - Evidence payload: deterministic graph facts plus retrieved code.
   * @returns Text, finish reason and token usage; usage is null if the provider omits it.
   * @throws Error if the provider answers with a non-2xx status.
   */
  complete(system: string, user: string): Promise<CompletionResult>;
}
