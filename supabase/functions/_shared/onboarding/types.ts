/**
 * New Customer Onboarding — shared contract.
 *
 * Design: claude/CreditPilot_Onboarding_Build_Plan.md (Project files).
 *
 * The pipeline core (pipeline.ts) is pure orchestration: every external
 * source (registries, sanctions lists, Keen, EDGAR, bureau reports, macro
 * context, existing customers) is reached through the `OnboardingProviders`
 * interface below. Production wires real adapters; the golden-prospect
 * harness (tests/onboarding) wires fixture providers. This is what lets the
 * whole decision path be tested without a live client.
 */

// ─── Application (what the applicant / credit team submits) ──────────────────

export type EntityType =
  | "corporation" | "llc" | "partnership" | "sole_proprietor"
  | "ltd" | "plc" | "gmbh" | "ag" | "sa" | "bv" | "other";

export interface Person {
  name: string;
  role: "officer" | "director" | "owner" | "guarantor";
  ownership_pct?: number;
  date_of_birth?: string; // never stored after screening
  country_code?: string;
}

export interface Address {
  line1: string;
  city: string;
  region?: string;
  postal_code: string;
  country_code: string;
}

export interface TradeReference {
  company_name: string;
  contact_email?: string;
}

export interface FinancialStatement {
  period_end: string;
  statement_quality: "audited" | "reviewed" | "compiled" | "tax_return" | "management";
  currency: string;
  revenue?: number;
  ebitda?: number;
  net_income?: number;
  total_assets?: number;
  total_liabilities?: number;
  current_assets?: number;
  current_liabilities?: number;
  equity?: number;
  cash?: number;
}

export interface CreditApplication {
  application_id: string;
  submitted_by: "credit_team" | "sales_rep" | "buyer";
  legal_name: string;
  trade_name?: string;
  entity_type?: EntityType;
  country_code?: string;
  registration_no?: string;
  tax_id?: string;          // EIN (US), VAT (EU/UK)
  duns?: string;
  website?: string;
  sector?: string;          // industry, matched against Industry agent sectors
  is_public?: boolean;
  ticker?: string;
  cik?: string;
  lei?: string;
  /** Company Lookup id (gb:00445790, us:sec-0000320193, lei:…): the company's ID across CreditPilot, Company Lookup and Keen */
  company_id?: string;
  date_established?: string; // as stated by applicant
  billing_address?: Address;
  address_type?: "commercial" | "residential" | "virtual" | "po_box";
  ap_contact_email?: string;
  people: Person[];
  credit_request: {
    amount_usd?: number;
    terms_days?: number;
    monthly_purchases_usd?: number;
    invoicing_currency?: string;
  };
  trade_references: TradeReference[];
  bank_reference?: { bank_name: string };
  financial_statements: FinancialStatement[];
  /** A private company's statements in Keen's template shape (keen_statements.ts); Keen scores them. */
  keen_statements?: import("./keen_statements.ts").KeenStatements;
  bureau_report?: BureauReport;   // uploaded PDF, already parsed
  /** Scores from third-party providers, typed from their reports (score_providers.ts). */
  provider_scores?: ProviderScore[];
  signatures: {
    terms?: boolean;
    credit_check_consent?: boolean;
    personal_guarantee?: boolean;
  };
}

// ─── Provider results ─────────────────────────────────────────────────────────

export interface RegistryRecord {
  source: "company_lookup" | "companies_house" | "sec_edgar" | "gleif" | "state_registry" | "national_registry";
  found: boolean;
  /** No registry could be checked (no free source for this country, or the source failed).
   *  Recorded as a gap, never as a fraud flag. */
  unavailable?: boolean;
  /** Why the registry could not be checked (shown in the audit trail). */
  unavailable_reason?: string;
  registration_no?: string;
  status?: "active" | "dissolved" | "dormant";
  legal_name?: string;
  formation_date?: string;
  officers?: Person[];
  owners?: Person[];   // e.g. UK PSC register
  /** The Company Lookup card the record came from (source "company_lookup"). */
  lookup?: LookupSummary;
}

/** What screening keeps from a Company Lookup card: its verdict, flags and the sources checked. */
export interface LookupSummary {
  company_id: string;
  verdict: "stop" | "check" | "clear" | string;
  as_of: string;
  flags: { level: string; label: string; detail?: string; source?: string }[];
  sources: { name: string; result: string; url?: string }[];
}

export interface TaxIdCheck {
  source: "vies" | "hmrc_vat" | "ein_format";
  valid: boolean;
  registered_name?: string;
}

export interface SanctionsEntry {
  list: "OFAC_SDN" | "OFAC_CONS" | "EU" | "UK" | "UN";
  name: string;
  type: "entity" | "person";
  aliases?: string[];
  country_code?: string;
  date_of_birth?: string;
  list_id?: string;          // the list's own reference, for the audit trail
}

export interface ScoreResult {
  provider: "keen" | "bureau_report" | string;
  score: number;            // normalized 0–100, higher = safer
  model_version?: string;
  reason_codes?: string[];
  max_credit_recommendation_usd?: number;
  /** Keen only: what the score was read from, for the prospect page and the customer record. */
  keen?: KeenDetail;
}

export interface KeenDetail {
  label?: string;                 // "Strong", "Watch", …
  as_of?: string;                 // fiscal year end of the 10-K scored
  company_name?: string;
  ticker?: string;
  filing?: { form?: string; fiscal_year?: number; filed?: string; accession?: string };
  reasons: { code: string; text: string; direction: "positive" | "negative" | string }[];
  warnings: string[];
}

export interface ProviderScore {
  provider: string;          // score_providers.ts id: dnb, creditsafe, coface, allianz_trade, experian, other
  raw: string | number;      // the provider's own value ("72", "B", "4")
  as_of?: string;            // the report's date
  max_credit_usd?: number;   // the provider's credit recommendation, if it gives one
  name?: string;             // for "other": the provider's name
  report?: { path: string; file_name: string };  // the provider's report, in the private credit-reports bucket
}

export interface BureauReport {
  bureau: string;           // "Experian", "D&B", "Creditsafe", …
  score_normalized: number; // 0–100, higher = safer
  max_credit_recommendation_usd?: number;
  avg_days_beyond_terms?: number;
  liens_or_judgments?: number;
}

export type ProviderError = {
  error: "timeout" | "insufficient_data" | "unavailable" | "not_found";
  /** The provider's own reason code (Keen: no-ticker, foreign-filer, bank, not-covered, …). */
  reason?: string;
};

export interface MacroContextEvent {
  source_agent: "country_risk_agent" | "industry_risk_agent" | "fx_risk_agent" | "news_agent";
  event_type: string;
  severity: "critical" | "high" | "medium" | "low" | "info";
  key: string;  // country code, sector, or currency code
  title: string;
}

export interface ExistingCustomerMatch {
  customer_id: string;
  company_name: string;
  matched_on: "duns" | "tax_id" | "registration_no" | "lei" | "name";
}

/** Everything the pipeline may ask the outside world. All async. */
export interface OnboardingProviders {
  findExistingCustomer(app: CreditApplication): Promise<ExistingCustomerMatch | null>;
  lookupRegistry(app: CreditApplication): Promise<RegistryRecord>;
  checkTaxId(app: CreditApplication): Promise<TaxIdCheck | null>;
  domainAgeMonths(website: string): Promise<number | null>;
  /** Sanctions entries to compare against. `subjects` lets a live adapter pre-filter
   *  the full lists (tens of thousands of names) down to plausible candidates. */
  sanctionsList(subjects?: string[]): Promise<SanctionsEntry[]>;
  publicFinancials(app: CreditApplication): Promise<FinancialStatement[] | ProviderError>;
  /** `financials`: what analysis found (SEC filings or uploads), so Keen scores on the same figures. */
  keenScore(app: CreditApplication, financials?: FinancialStatement[]): Promise<ScoreResult | ProviderError>;
  macroContext(country_code: string | undefined, sector: string | undefined, currency: string | undefined): Promise<MacroContextEvent[]>;
}

// ─── Settings (company_settings › onboarding.*; defaults in settings.ts) ──────

export interface OnboardingSettings {
  template: {
    trade_references: {
      large_revenue_usd: number; large: number;
      mid_revenue_usd: number; mid: number;
      small: number; fewer_if_strong_or_better: number;
    };
    statements_required_above_usd: number;      // private companies only
    guarantee_required_if_entity_younger_than_months: number;
  };
  screening: {
    name_match_review_threshold: number;        // 0–1
    name_match_hit_threshold: number;           // 0–1, plus country agreement
    fraud_flags_for_review: number;             // combination rule
    young_entity_months: number;
    young_entity_large_request_usd: number;
    new_domain_months: number;
  };
  limits: {
    needs_buffer_pct: number;
    working_capital_pct: number;
    net_worth_pct: number;
    statement_haircuts_pct: Record<FinancialStatement["statement_quality"], number>;
    macro_haircut_pct: number;                  // once, if country or currency has high+ event
    score_multipliers: Record<import("../score_scale.ts").ScoreKey, number>;
    higher_limit_note_ratio: number;            // supportable ≥ ratio × requested
    rounding_usd: number;                       // round down to this step
    warning_cut_pct?: number;                   // cut per warning (Adequate or better); 0 = none
    warning_cut_max_pct?: number;               // most the warnings may cut in total
  };
  financials: {
    /** Newer accounts are needed once the financial year end is this many months old, by score. */
    max_age_months_70_plus: number;
    max_age_months_55_to_69: number;
    max_age_months_40_to_54: number;
    max_age_months_below_40: number;
    max_age_months_no_score: number;
    /** "Due soon" this many months before the limit. */
    due_soon_months: number;
  };
  sources: {
    score_order: string[];                      // e.g. ["keen", "bureau_report"]; first with a score wins
  };
}

// ─── Pipeline outcome (what the harness asserts on) ───────────────────────────

export type Stage = "application" | "completeness" | "screening" | "analysis" | "decision" | "approval" | "conditions" | "active";

export type FraudFlag =
  | "YOUNG_ENTITY_LARGE_REQUEST" | "NEW_DOMAIN" | "ADDRESS_RISK" | "FORMATION_DATE_MISMATCH" | "REGISTRY_NOT_FOUND"
  | "REGISTRY_INACTIVE"   // dissolved or dormant: always review on its own
  | "TAX_ID_INVALID"
  | "COMPANY_LOOKUP_STOP"; // the Company Lookup card has a stop-level flag: always review on its own

export interface ScreeningHit {
  subject: string;           // name screened
  subject_type: "entity" | "person";
  list_entry: string;
  list: string;
  similarity: number;
  status: "open" | "confirmed" | "cleared";  // a person disposes; the agent never clears
  /** What the reviewer needs to decide: the listed party's country and date of birth,
   *  and whether they agree with the applicant's. */
  list_country?: string;
  list_dob?: string;
  country_match?: boolean;
  dob_match?: boolean;
}

export interface OnboardingOutcome {
  application_id: string;
  stopped_at: Stage;           // last stage reached (decision = proposal ready for approval)
  route?: "new_customer" | "existing_customer_limit_review";
  duplicate_of?: string;
  events: string[];            // event types to emit via publishEvent, in order
  completeness?: {
    status: "complete" | "incomplete";
    missing: string[];
    reg_b_clock_days?: number;
  };
  screening?: {
    status: "pass" | "review" | "fail";
    checks: string[];          // check names run, e.g. "companies_house", "hmrc_vat", "sanctions_entity"
    people_screened: number;
    hits: ScreeningHit[];
    fraud_flags: FraudFlag[];
    /** The Company Lookup card screening used, when the application has a company ID. */
    lookup?: LookupSummary;
  };
  analysis?: {
    financials_source?: "uploaded_statements" | "sec_edgar" | "none";
    statement_quality?: FinancialStatement["statement_quality"];
    score_source?: string;
    score?: number;
    /** The provider's own value as shown to people (e.g. "D&B report"). */
    score_raw?: string;
    /** The score's label on CreditPilot's scale (score_scale.ts). */
    band?: import("../score_scale.ts").ScoreKey;
    /** Set when the score came from Keen. */
    keen?: KeenDetail;
    fallbacks: { provider: string; reason: string }[];
    macro_context: MacroContextEvent[];
    /** How old the accounts scored are, against the limit for this score. */
    financials_age?: import("./keen_statements.ts").FinancialsAge;
  };
  proposal?: {
    decision: "approve_as_requested" | "counteroffer" | "decline_review";
    human_required: true;
    requested_usd?: number;
    recommended_usd?: number;
    supportable_usd?: number;
    proposed_usd?: number;
    binding_method?: "needs_based" | "working_capital" | "net_worth" | "bureau_recommendation";
    higher_limit_note: boolean;
    macro_haircut_applied: boolean;
    reason_codes: string[];
    /** Working shown in the memo: needs, each cap, cap after band and macro. */
    needs_usd?: number;
    caps?: { working_capital?: number; net_worth?: number; bureau_recommendation?: number };
    risk_adjusted_cap_usd?: number;
    /** Trade references the policy asks of this applicant (by size and score), and how many were given. */
    trade_references?: { required: number; provided: number };
    /** Warnings the approver must confirm (warnings.ts), and the policy's cut for them (0 by default). */
    warnings?: string[];
    warning_cut_pct?: number;
  };
}
