import type { Decision, Evaluation } from "./types.js";

export interface AgreementRow {
  levelId: string;
  decision: Decision;
  humanVerdict: "approved" | "rejected";
  agree: boolean | null; // null when decision is REVISE (excluded from rate)
}

export interface AgreementReport {
  totalWithVerdict: number;
  agrees: number;
  disagrees: number;
  reviseExcluded: number;
  agreementRate: number | null;
  rows: AgreementRow[];
}

/**
 * Human verdict mapping: approved <-> KEEP, rejected <-> DISCARD.
 * REVISE decisions are excluded from the agreement-rate denominator
 * (counted separately) so thresholds can be tuned against clear cases.
 */
export function computeAgreement(evaluations: Evaluation[]): AgreementReport {
  const rows: AgreementRow[] = [];
  let agrees = 0;
  let disagrees = 0;
  let reviseExcluded = 0;

  for (const ev of evaluations) {
    const verdict = ev.humanVerdict?.verdict;
    if (!verdict) continue;
    if (ev.decision === "REVISE") {
      reviseExcluded++;
      rows.push({ levelId: ev.levelId, decision: ev.decision, humanVerdict: verdict, agree: null });
      continue;
    }
    const agree = (verdict === "approved" && ev.decision === "KEEP") || (verdict === "rejected" && ev.decision === "DISCARD");
    if (agree) agrees++;
    else disagrees++;
    rows.push({ levelId: ev.levelId, decision: ev.decision, humanVerdict: verdict, agree });
  }

  const denom = agrees + disagrees;
  return {
    totalWithVerdict: rows.length,
    agrees,
    disagrees,
    reviseExcluded,
    agreementRate: denom === 0 ? null : Math.round((agrees / denom) * 1000) / 1000,
    rows
  };
}
