/**
 * Turns a transport failure into a message naming the endpoint and the remedy.
 *
 * A bare `fetch failed` hides the cause: a stopped local server, a mistyped host and
 * a cold-model timeout are indistinguishable without it, yet each has a different fix.
 *
 * @param err - Value thrown by fetch.
 * @param baseUrl - Endpoint that was contacted.
 * @returns Error with an actionable message; the original is preserved as `cause`.
 */
export function transportError(err: unknown, baseUrl: string): Error {
  const code = (err as any)?.cause?.code ?? (err as any)?.code ?? '';
  const hint =
    code === 'ECONNREFUSED'
      ? `No server is listening at ${baseUrl}. Start your model server, or point LLM_BASE_URL at a hosted provider.`
      : code === 'ENOTFOUND'
        ? `Host in ${baseUrl} does not resolve. Check LLM_BASE_URL.`
        : code === 'UND_ERR_HEADERS_TIMEOUT'
          ? `The model at ${baseUrl} did not respond in time. Raise LLM_TIMEOUT_MS, or lower LLM_OUTPUT_RESERVE so generation stays bounded.`
          : `Request to ${baseUrl} failed (${code || 'unknown cause'}).`;

  const out = new Error(hint);
  (out as any).cause = err;

  return out;
}
