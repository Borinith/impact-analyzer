import { ResolvedCitation } from "./verdict.validator.js";

export type Citation = {
  path: string;
  line: number;
};

export type Claim = {
  text: string;
  citations: Citation[];
};

export enum VerdictStatus {
  Breaking = 'breaking',
  Safe = 'safe',
  Uncertain = 'uncertain'
}

export type Verdict = {
  status: VerdictStatus;
  claims: Claim[];
  missingEvidence: string[];
};

export type ValidationReport = {
  verdict: Verdict;
  rejected: { claim: Claim; reason: string; }[];
  hallucinatedCitations: Citation[];
  resolvedCitations: ResolvedCitation[];
  offTargetCitations: Citation[];
  citationPrecision: number | null;
  clientGroundedClaims: number;
  forcedUncertain: string | null;
  uncoveredTerms: string[];
};
