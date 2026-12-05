/** SEC filing risk-signal codes in plain words, for event text and the screens (one list for both). */
export const SEC_SIGNAL_LABEL: Record<string, string> = {
  going_concern_warning: "doubt about its ability to continue (going concern)",
  "cash_runway_<3_quarters": "cash for under three quarters",
  covenant_waiver: "a covenant waiver",
  ceo_departure: "its CEO leaving",
  strategic_alternatives_sought: "a search for strategic alternatives (a possible sale or restructuring)",
  revenue_miss: "revenue below expectations",
  cash_decline: "falling cash",
  declining_cash_position: "falling cash",
  lender_waiver_discussions: "talks with lenders about waivers",
  workforce_reduction: "job cuts",
  bankruptcy_filing: "a bankruptcy or receivership filing (8-K item 1.03)",
  debt_acceleration: "a debt obligation made due early (8-K item 2.04)",
  non_reliance_restatement: "earlier financial statements that can no longer be relied on (8-K item 4.02)",
  exit_costs_layoffs: "exit costs or layoffs (8-K item 2.05)",
  material_impairment: "a material impairment (8-K item 2.06)",
  auditor_change: "a change of auditor (8-K item 4.01)",
};

export const secSignalLabel = (code: string) => SEC_SIGNAL_LABEL[code] ?? code.replace(/_/g, " ");

/** "Risk signals in 10-K (2025-03-27): going_concern_warning, …" → plain words. */
export function plainSecText(text: string): string {
  return text.replace(/\b(going_concern_warning|cash_runway_<3_quarters|covenant_waiver|ceo_departure|strategic_alternatives_sought|revenue_miss|cash_decline|declining_cash_position|lender_waiver_discussions|workforce_reduction|bankruptcy_filing|debt_acceleration|non_reliance_restatement|exit_costs_layoffs|material_impairment|auditor_change)\b/g, (m) => secSignalLabel(m))
    .replace(/^Risk signals in /, "Warning signs in its ");
}
