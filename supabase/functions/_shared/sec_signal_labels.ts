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
  delisting_notice: "a delisting notice (8-K item 3.01)",
  officer_change: "a director or officer change (8-K item 5.02)",
  cybersecurity_incident: "a material cybersecurity incident (8-K item 1.05)",
  material_agreement_terminated: "a material agreement ended (8-K item 1.02)",
  late_filing: "a late-filing notice (NT 10-K or NT 10-Q)",
};

export const secSignalLabel = (code: string) => SEC_SIGNAL_LABEL[code] ?? code.replace(/_/g, " ");

/** "Risk signals in 10-K (2025-03-27): going_concern_warning, …" → plain words. */
export function plainSecText(text: string): string {
  return text.replace(/\b(going_concern_warning|cash_runway_<3_quarters|covenant_waiver|ceo_departure|strategic_alternatives_sought|revenue_miss|cash_decline|declining_cash_position|lender_waiver_discussions|workforce_reduction|bankruptcy_filing|debt_acceleration|non_reliance_restatement|exit_costs_layoffs|material_impairment|auditor_change|delisting_notice|officer_change|cybersecurity_incident|material_agreement_terminated|late_filing)\b/g, (m) => secSignalLabel(m))
    .replace(/^Risk signals in /, "Warning signs in its ");
}
