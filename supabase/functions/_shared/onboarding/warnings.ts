/**
 * Warnings on a new-customer proposal that the score's share of the cap does not price in. By
 * default they cut nothing: the approver must confirm each before approving (founder
 * 2026-12-14). A company can set a cut per warning in Settings › Credit policy
 * (onboarding.limits.warning_cut_pct, at most warning_cut_max_pct in total), applied to
 * Adequate-or-better scores only: Watch and below already have a smaller share of the cap.
 * The screens import this list, so the labels never drift.
 */
export const WARNING_LABEL: Record<string, string> = {
  TRADE_REFERENCES_SHORT: "Fewer trade references than the policy asks for",
  FINANCIALS_STALE: "The accounts are older than this score allows",
  SCORE_FALLBACK: "The preferred score source was unavailable; a fallback was used",
  SCREENING_FLAGS: "Screening raised flags (for example a new website or a young company) that did not stop the application",
  NEGATIVE_NEWS: "A high or critical news alert names this company",
};

export const WARNING_CODES = Object.keys(WARNING_LABEL);

export function warningsOf(reasonCodes: string[] | null | undefined): string[] {
  return (reasonCodes ?? []).filter((c) => WARNING_CODES.includes(c));
}

/** Bands that the score multiplier does not reduce (share of the cap 100% by default). */
const FULL_SHARE = new Set(["very_strong", "strong", "adequate"]);

/**
 * The proposed amount after the policy's warning cut, rounded down like every limit.
 * cut = min(per warning × count, max); 0 by default, so nothing changes.
 */
export function applyWarningCut(
  proposed: number, warnings: string[], band: string | null | undefined,
  limits: { warning_cut_pct?: number; warning_cut_max_pct?: number; rounding_usd: number },
): { proposed: number; cut_pct: number } {
  const per = Math.max(0, Number(limits.warning_cut_pct ?? 0));
  const max = Math.max(0, Number(limits.warning_cut_max_pct ?? 30));
  if (!per || !warnings.length || !band || !FULL_SHARE.has(band) || proposed <= 0) return { proposed, cut_pct: 0 };
  const cut_pct = Math.min(per * warnings.length, max, 100);
  const step = Math.max(1, Number(limits.rounding_usd) || 1);
  return { proposed: Math.floor((proposed * (1 - cut_pct / 100)) / step) * step, cut_pct };
}
