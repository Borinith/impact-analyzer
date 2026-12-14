import { RetrievedChunk } from '../src/retrieval/context-builder.js';
import { Claim, Verdict, VerdictStatus } from '../src/retrieval/verdict.schema.js';
import { validateVerdict } from '../src/retrieval/verdict.validator.js';

describe('validateVerdict', () => {
  const chunk: RetrievedChunk = { path: 'a.ts', symbol: 'm', startLine: 10, endLine: 20, body: '', rank: 1 };
  const baseCtx = { chunks: [chunk], dropped: [] as { path: string }[], graphFiles: new Set(['Server.cs']) };
  const claim = (line: number, path = 'a.ts'): Claim => ({ text: 't', citations: [{ path, line }] });
  const verdict = (status: VerdictStatus, claims: Claim[]): Verdict => ({ status, claims });

  it('Keeps a claim citing a retrieved line', () => {
    const r = validateVerdict(verdict(VerdictStatus.Breaking, [claim(15)]), baseCtx);
    expect(r.verdict.status).toBe(VerdictStatus.Breaking);
    expect(r.verdict.claims).toHaveLength(1);
    expect(r.rejected).toHaveLength(0);
    expect(r.hallucinatedCitations).toHaveLength(0);
    expect(r.clientGroundedClaims).toBe(1);
    expect(r.forcedUncertain).toBeNull();
  });

  it('Rejects a citation outside every chunk', () => {
    const r = validateVerdict(verdict(VerdictStatus.Breaking, [claim(99)]), baseCtx);
    expect(r.verdict.claims).toHaveLength(0);
    expect(r.rejected).toHaveLength(1);
    expect(r.hallucinatedCitations).toEqual([{ path: 'a.ts', line: 99 }]);
    expect(r.verdict.status).toBe(VerdictStatus.Uncertain);
    expect(r.forcedUncertain).toMatch(/No grounded claims/);
  });

  it('Rejects a real file with a wrong line', () => {
    const r = validateVerdict(verdict(VerdictStatus.Breaking, [claim(5)]), baseCtx);
    expect(r.rejected).toHaveLength(1);
    expect(r.hallucinatedCitations).toEqual([{ path: 'a.ts', line: 5 }]);
  });

  it('Forces uncertain when context was truncated', () => {
    const ctx = { ...baseCtx, dropped: [{ path: 'b.ts' }] };
    const r = validateVerdict(verdict(VerdictStatus.Safe, [claim(15)]), ctx);
    expect(r.verdict.status).toBe(VerdictStatus.Uncertain);
    expect(r.forcedUncertain).toMatch(/truncated/);
    expect(r.verdict.claims).toHaveLength(1); // цитата валидна, но статус принудительно uncertain
  });

  it('Forces uncertain for safe without client evidence', () => {
    const serverChunk: RetrievedChunk = { path: 'Server.cs', symbol: 'S', startLine: 1, endLine: 50, body: '', rank: 1 };
    const ctx = { chunks: [serverChunk], dropped: [] as { path: string }[], graphFiles: new Set(['Server.cs']) };
    const r = validateVerdict(verdict(VerdictStatus.Safe, [claim(20, 'Server.cs')]), ctx);
    expect(r.verdict.status).toBe(VerdictStatus.Uncertain);
    expect(r.clientGroundedClaims).toBe(0);
    expect(r.forcedUncertain).toMatch(/client-grounded/);
  });

  it('Forces uncertain when all claims are rejected', () => {
    const r = validateVerdict(verdict(VerdictStatus.Breaking, [claim(99), claim(5)]), baseCtx);
    expect(r.verdict.status).toBe(VerdictStatus.Uncertain);
    expect(r.verdict.claims).toHaveLength(0);
    expect(r.rejected).toHaveLength(2);
  });

  it('Keeps good citations and records bad ones within a claim', () => {
    const c: Claim = { text: 't', citations: [{ path: 'a.ts', line: 15 }, { path: 'a.ts', line: 99 }] };
    const r = validateVerdict(verdict(VerdictStatus.Breaking, [c]), baseCtx);
    expect(r.verdict.claims[0].citations).toEqual([{ path: 'a.ts', line: 15 }]);
    expect(r.hallucinatedCitations).toEqual([{ path: 'a.ts', line: 99 }]);
    expect(r.rejected).toHaveLength(0);
  });
});
