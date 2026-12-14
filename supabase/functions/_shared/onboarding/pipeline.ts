/**
 * New Customer Onboarding pipeline core (pure orchestration, injected providers).
 *
 * Stages: completeness → screening → analysis → decision proposal.
 * Approval, conditions and activation happen after a person acts on the
 * proposal (CIA NEW_CREDIT_LIMIT pending_action), outside this function.
 *
 * Nothing here writes to the database or calls the network directly: every
 * outside answer comes from `providers`, and the returned outcome lists the
 * events the caller publishes (via publishEvent) and what it stores. The
 * golden-prospect harness (tests/onboarding) runs this exact code with
 * fixture providers.
 *
 * Rules and numbers: tests/onboarding/README.md and settings.ts.
 */
import type {
  CreditApplication, FinancialStatement, FraudFlag, KeenDetail, MacroContextEvent, OnboardingOutcome,
  OnboardingProviders, OnboardingSettings, Person, ScreeningHit,
} from "./types.ts";
import { ONBOARDING_DEFAULTS } from "./settings.ts";
import { requiredTradeReferences } from "./trade_references.ts";
import { financialsAge, statementFromKeen } from "./keen_statements.ts";
import { activeScoreOrder, PROVIDER, SCORE_PROVIDERS } from "./score_providers.ts";
import { selectCreditScore } from "../skills/analytical/select-credit-score.ts";
import { calculateOnboardingLimit, scoreToBand } from "../skills/analytical/calculate-onboarding-limit.ts";
import { matchSanctionsName, normalize, prepareSanctionsList, type PreparedEntry } from "../skills/analytical/match-sanctions-name.ts";
import { applyWarningCut, warningsOf } from "./warnings.ts";

export interface RunOptions {
  settings?: OnboardingSettings;
  /** ISO date used for entity age, domain age and clocks. Defaults to today. */
  asOf?: string;
  /** Decisions a person already made at Screening, so a re-run does not raise them again.
   *  The agent never fills this; only a disposition by a signed-in user does. */
  cleared?: {
    hits?: { subject: string; list_entry: string }[];
    fraud_flags_accepted?: boolean;
  };
  /** The public demo: every application gets this score, so the demo shows the workflow, not
   *  the data. Never set outside the demo. */
  demoScore?: number;
  /** Keen paused (KEEN_IN_ONBOARDING false): not asked for a score, and every application above
   *  the threshold needs a third-party score. The edge function sets it; tests choose. */
  keenPaused?: boolean;
}

const REG_B_INCOMPLETE_DAYS = 30;

export async function runOnboarding(
  appIn: CreditApplication,
  providers: OnboardingProviders,
  opts: RunOptions = {},
): Promise<OnboardingOutcome> {
  let app = appIn;
  const settings = opts.settings ?? ONBOARDING_DEFAULTS;
  const asOf = opts.asOf ?? new Date().toISOString().slice(0, 10);
  // A private company's statements entered for Keen also give the limit caps their figures.
  if (!app.financial_statements?.length && app.keen_statements) {
    const st = statementFromKeen(app.keen_statements);
    if (st) app = { ...app, financial_statements: [st] };
  }
  const out: OnboardingOutcome = {
    application_id: app.application_id,
    stopped_at: "application",
    events: ["APPLICATION_SUBMITTED"],
  };

  // ─── 1. Existing customer: never create a duplicate ────────────────────────
  const existing = await providers.findExistingCustomer(app);
  if (existing) {
    out.stopped_at = "completeness";
    out.route = "existing_customer_limit_review";
    out.duplicate_of = existing.customer_id;
    return out;
  }
  out.route = "new_customer";

  // ─── 2. Completeness ───────────────────────────────────────────────────────
  out.stopped_at = "completeness";
  const missing = completenessGaps(app, settings, asOf, !!opts.keenPaused).filter((m) => !(m === "credit_score" && opts.demoScore !== undefined));
  if (missing.length) {
    out.completeness = { status: "incomplete", missing, reg_b_clock_days: REG_B_INCOMPLETE_DAYS };
    out.events.push("APPLICATION_INCOMPLETE");
    return out;
  }
  out.completeness = { status: "complete", missing: [] };

  // ─── 3. Screening ──────────────────────────────────────────────────────────
  out.stopped_at = "screening";
  const screening = await screen(app, providers, settings, asOf, opts.cleared);
  out.screening = screening;
  if (screening.status === "fail") {
    out.events.push("SANCTIONS_HIT");
    out.proposal = {
      decision: "decline_review", human_required: true,
      requested_usd: app.credit_request.amount_usd,
      higher_limit_note: false, macro_haircut_applied: false,
      reason_codes: ["SANCTIONS_MATCH"],
    };
    return out;
  }
  if (screening.status === "review") {
    out.events.push("SCREENING_REVIEW");
    return out;
  }
  out.events.push("SCREENING_PASS");

  // ─── 4. Analysis ───────────────────────────────────────────────────────────
  out.stopped_at = "analysis";
  const fallbacks: { provider: string; reason: string }[] = [];

  let financials_source: "uploaded_statements" | "sec_edgar" | "none" = "none";
  let statement: FinancialStatement | undefined;
  if (app.is_public) {
    const pub = await providers.publicFinancials(app);
    if (Array.isArray(pub) && pub.length) { statement = latest(pub); financials_source = "sec_edgar"; }
    else fallbacks.push({ provider: "sec_edgar", reason: Array.isArray(pub) ? "not_found" : pub.error });
  }
  if (!statement && app.financial_statements.length) {
    statement = latest(app.financial_statements);
    financials_source = "uploaded_statements";
  }
  // Balance-sheet caps need USD figures. Conversion arrives with the FX adapter;
  // until then a non-USD statement is shown but not used for caps.
  let capStatement = statement;
  if (statement && statement.currency.toUpperCase() !== "USD") {
    fallbacks.push({ provider: "statements", reason: "currency_conversion_needed" });
    capStatement = undefined;
  }

  // One score counts: the first source in the company's priority list that has one
  // (Keen if the company uses it, then whatever else it uses). Never an average.
  const picked = opts.demoScore !== undefined
    ? { source: "demo", result: { score: opts.demoScore, raw: `Demo score ${opts.demoScore}` } as { score: number; raw: string; max_credit_recommendation_usd?: number; keen?: unknown }, fallbacks: [], used_fallback: false }
    : await selectCreditScore(opts.keenPaused ? settings.sources.score_order.filter((id) => id !== "keen") : activeScoreOrder(settings.sources.score_order), {
    keen: async () => {
      const r = await providers.keenScore(app, statement ? [statement] : app.financial_statements);
      if ("error" in r) return { error: r.reason ? `${r.error}:${r.reason}` : r.error };
      return { ...r, raw: r.keen?.label ? `${r.score} ${r.keen.label}` : String(r.score) };
    },
    bureau_report: async () => app.bureau_report
      ? { score: app.bureau_report.score_normalized, raw: `${app.bureau_report.bureau} report` }
      : { error: "not_found" },
    // Third-party providers: the score the credit team typed from the provider's report.
    ...Object.fromEntries(SCORE_PROVIDERS.filter((p) => p.id !== "keen").map((p) => [p.id, async () => {
      const entry = (app.provider_scores ?? []).find((x) => x.provider === p.id);
      if (!entry) return { error: "not_entered" };
      const score = p.normalize(entry.raw);
      if (score === null) return { error: "not_a_score" };
      const who = p.id === "other" && entry.name ? entry.name : p.name;
      return { score, raw: `${who} ${entry.raw}`, max_credit_recommendation_usd: entry.max_credit_usd, as_of: entry.as_of };
    }])),
  });
  // A provider the company uses but nobody entered for this applicant is not a gap worth listing.
  fallbacks.push(...picked.fallbacks.filter((f) => f.reason !== "not_entered"));
  const score = picked.result?.score;
  const score_source = picked.source;
  const maxCredit: number[] = [];
  if (picked.source === "keen" && picked.result?.max_credit_recommendation_usd !== undefined) maxCredit.push(picked.result.max_credit_recommendation_usd);
  if (app.bureau_report?.max_credit_recommendation_usd !== undefined) maxCredit.push(app.bureau_report.max_credit_recommendation_usd);
  if (picked.source && PROVIDER[picked.source] && picked.source !== "keen" && picked.result?.max_credit_recommendation_usd !== undefined) maxCredit.push(picked.result.max_credit_recommendation_usd);
  const band = scoreToBand(score);

  const currency = app.credit_request.invoicing_currency?.toUpperCase();
  const macro_context = await providers.macroContext(app.country_code, app.sector, currency);
  const severe = (e: MacroContextEvent) => e.severity === "high" || e.severity === "critical";
  const macro = {
    country: macro_context.some((e) => e.source_agent === "country_risk_agent" && e.key === app.country_code && severe(e)),
    fx: !!currency && currency !== "USD" && macro_context.some((e) => e.source_agent === "fx_risk_agent" && e.key === currency && severe(e)),
  };

  // How old the accounts are: Keen's year end when Keen scored them, else the statement used.
  const fin = settings.financials ?? ONBOARDING_DEFAULTS.financials;
  const financials_age = financialsAge(
    (picked.source === "keen" ? (picked.result?.keen as { as_of?: string } | undefined)?.as_of : undefined) ?? statement?.period_end,
    asOf, score, fin);

  out.analysis = {
    financials_age,
    financials_source,
    statement_quality: statement?.statement_quality,
    score_source, score, score_raw: picked.result?.raw, band: band ?? undefined,
    ...(picked.source === "keen" && picked.result?.keen ? { keen: picked.result.keen as KeenDetail } : {}),
    fallbacks, macro_context,
  };

  // ─── 5. Decision proposal (a person always approves) ───────────────────────
  const limit = calculateOnboardingLimit({
    requested_usd: app.credit_request.amount_usd ?? 0,
    monthly_purchases_usd: app.credit_request.monthly_purchases_usd,
    terms_days: app.credit_request.terms_days,
    statement: capStatement,
    max_credit_recommendations_usd: maxCredit,
    band,
    macro,
    limits: settings.limits,
  });
  const reason_codes = [...limit.reason_codes];
  // Trade references are judged once size and score are known (policy: by revenue and score).
  // Short is shown to the approver; it does not stop the application.
  const refsNeeded = requiredTradeReferences(
    (settings.template ?? ONBOARDING_DEFAULTS.template).trade_references ?? ONBOARDING_DEFAULTS.template.trade_references,
    statement?.currency?.toUpperCase() === "USD" ? statement?.revenue : undefined, band);
  if ((app.trade_references?.length ?? 0) < refsNeeded) reason_codes.push("TRADE_REFERENCES_SHORT");
  if (picked.used_fallback) reason_codes.push("SCORE_FALLBACK");
  if (financials_age?.status === "stale") reason_codes.push("FINANCIALS_STALE");
  if ((out.screening?.fraud_flags?.length ?? 0) > 0) reason_codes.push("SCREENING_FLAGS");
  if (macro_context.some((e) => e.source_agent === "news_agent" && severe(e))) reason_codes.push("NEGATIVE_NEWS");
  // Warnings the approver confirms; a cut only if the policy sets one (0 by default).
  const warnings = warningsOf(reason_codes);
  const cut = applyWarningCut(limit.proposed_usd ?? 0, warnings, band, { ...ONBOARDING_DEFAULTS.limits, ...settings.limits });
  if (cut.cut_pct > 0) reason_codes.push("WARNING_CUT");

  out.stopped_at = "decision";
  out.events.push("CREDIT_ANALYSIS_COMPLETE");
  out.proposal = {
    decision: limit.decision, human_required: true,
    requested_usd: limit.requested_usd,
    recommended_usd: limit.recommended_usd,
    supportable_usd: limit.supportable_usd,
    proposed_usd: cut.cut_pct > 0 ? cut.proposed : limit.proposed_usd,
    binding_method: limit.binding_method,
    higher_limit_note: limit.higher_limit_note,
    macro_haircut_applied: limit.macro_haircut_applied,
    reason_codes,
    needs_usd: limit.needs_usd,
    caps: limit.caps,
    risk_adjusted_cap_usd: limit.risk_adjusted_cap_usd,
    trade_references: { required: refsNeeded, provided: app.trade_references?.length ?? 0 },
    warnings,
    warning_cut_pct: cut.cut_pct,
  };
  return out;
}

// ─── Completeness ────────────────────────────────────────────────────────────

function completenessGaps(app: CreditApplication, s: OnboardingSettings, asOf: string, keenPaused: boolean): string[] {
  const missing: string[] = [];
  if (!app.legal_name?.trim()) missing.push("legal_name");
  if (!app.country_code) missing.push("country_code");
  if (!app.credit_request.amount_usd) missing.push("credit_request.amount_usd");
  // Above the threshold a credit score is needed. With Keen: a private company's statements (a
  // listed one is read from its 10-K) or a third-party score. Keen paused:
  // every company needs the credit provider's report.
  const hasScoreSource = (app.provider_scores ?? []).length > 0 || !!app.bureau_report || app.financial_statements.length > 0
    || (!keenPaused && (app.is_public || !!app.keen_statements));
  if ((app.credit_request.amount_usd ?? 0) > s.template.statements_required_above_usd && !hasScoreSource) {
    missing.push("credit_score");
  }
  const age = app.date_established ? monthsBetween(app.date_established, asOf) : undefined;
  const needsGuarantee = app.entity_type === "sole_proprietor" ||
    (age !== undefined && age < s.template.guarantee_required_if_entity_younger_than_months);
  if (needsGuarantee && !app.signatures.personal_guarantee) missing.push("personal_guarantee");
  if (!app.signatures.terms) missing.push("signature_terms");
  return missing;
}

// ─── Screening ───────────────────────────────────────────────────────────────

async function screen(app: CreditApplication, providers: OnboardingProviders, s: OnboardingSettings, asOf: string, cleared?: RunOptions["cleared"]) {
  const checks: string[] = [];
  const fraud_flags: FraudFlag[] = [];

  const registry = await providers.lookupRegistry(app);
  checks.push(`registry:${registry.source}`);
  if (registry.unavailable) checks.push(registry.unavailable_reason ? `registry_unavailable:${registry.unavailable_reason}` : "registry_unavailable");
  else if (!registry.found) fraud_flags.push("REGISTRY_NOT_FOUND");
  if (registry.found && registry.status && registry.status !== "active") fraud_flags.push("REGISTRY_INACTIVE");
  // A stop-level flag on the Company Lookup card is a prompt for a person, never a decline.
  if (registry.lookup?.flags.some((f) => f.level === "stop")) fraud_flags.push("COMPANY_LOOKUP_STOP");

  const tax = await providers.checkTaxId(app);
  if (tax) { checks.push(`tax_id:${tax.source}`); if (!tax.valid) fraud_flags.push("TAX_ID_INVALID"); }

  if (app.website) {
    checks.push("domain_age");
    const months = await providers.domainAgeMonths(app.website);
    if (months !== null && months < s.screening.new_domain_months) fraud_flags.push("NEW_DOMAIN");
  }

  const formed = registry.formation_date ?? app.date_established;
  if (formed && monthsBetween(formed, asOf) < s.screening.young_entity_months &&
      (app.credit_request.amount_usd ?? 0) > s.screening.young_entity_large_request_usd) {
    fraud_flags.push("YOUNG_ENTITY_LARGE_REQUEST");
  }
  if (registry.formation_date && app.date_established && registry.formation_date !== app.date_established) {
    fraud_flags.push("FORMATION_DATE_MISMATCH");
  }
  if (app.address_type && app.address_type !== "commercial") fraud_flags.push("ADDRESS_RISK");

  // Sanctions: entity names, then every person from the application and registry.
  const people = dedupePeople([...app.people, ...(registry.officers ?? []), ...(registry.owners ?? [])]);
  const entityNames = [app.legal_name, app.trade_name, registry.legal_name].filter(Boolean) as string[];
  const list = prepareSanctionsList(await providers.sanctionsList([...entityNames, ...people.map((p) => p.name)]));
  const hits: (ScreeningHit & { country_match: boolean })[] = [];

  checks.push("sanctions_entity");
  const seenEntity = new Set<string>();
  for (const name of entityNames) {
    const key = normalize(name, "entity").join(" ");
    if (seenEntity.has(key)) continue;
    seenEntity.add(key);
    const h = bestMatch(name, "entity", app.country_code, list, s);
    if (h) hits.push(h);
  }

  checks.push("sanctions_people");
  for (const p of people) {
    const h = bestMatch(p.name, "person", p.country_code, list, s, p.date_of_birth);
    if (h) hits.push(h);
  }

  const isCleared = (h: ScreeningHit) => (cleared?.hits ?? []).some((c) => c.subject === h.subject && c.list_entry === h.list_entry);
  const open = hits.filter((h) => !isCleared(h));
  const flagsOpen = !cleared?.fraud_flags_accepted;
  // A hit (fail) needs a near-exact name AND a second identifier: the country for an
  // entity; for a person, country and year of birth. Anything less is a review.
  const hardHit = open.some((h) => h.similarity >= s.screening.name_match_hit_threshold && h.country_match &&
    (h.subject_type === "entity" || h.dob_match === true));
  const forceReview = flagsOpen && (fraud_flags.includes("REGISTRY_INACTIVE") || fraud_flags.includes("COMPANY_LOOKUP_STOP"));
  const status: "pass" | "review" | "fail" = hardHit ? "fail"
    : open.length || forceReview || (flagsOpen && fraud_flags.length >= s.screening.fraud_flags_for_review) ? "review"
    : "pass";

  return {
    status,
    checks,
    people_screened: people.length,
    hits: hits.map(({ country_match: _c, ...h }) => (isCleared(h) ? { ...h, status: "cleared" as const } : h)),
    fraud_flags,
    ...(registry.lookup ? { lookup: registry.lookup } : {}),
  };
}

function bestMatch(
  subject: string, type: "entity" | "person", country: string | undefined,
  list: PreparedEntry[], s: OnboardingSettings, dob?: string,
): (ScreeningHit & { country_match: boolean }) | null {
  const m = matchSanctionsName(subject, type, list, s.screening.name_match_review_threshold);
  if (!m) return null;
  const country_match = !!country && !!m.entry.country_code && country.toUpperCase() === m.entry.country_code.toUpperCase();
  return {
    subject, subject_type: type, list_entry: m.entry.name, list: m.entry.list,
    similarity: Math.round(m.score * 1000) / 1000,
    status: "open",
    list_country: m.entry.country_code, list_dob: m.entry.date_of_birth,
    country_match, dob_match: type === "person" ? yearsAgree(dob, m.entry.date_of_birth) : undefined,
  };
}

/** True when both dates of birth are known and share a year (lists often give only a year). */
function yearsAgree(a?: string, b?: string): boolean {
  const ya = new Set(a?.match(/\b(19|20)\d{2}\b/g) ?? []);
  return (b?.match(/\b(19|20)\d{2}\b/g) ?? []).some((y) => ya.has(y));
}

function dedupePeople(people: Person[]): Person[] {
  const seen = new Map<string, Person>();
  for (const p of people) {
    const k = personKey(p.name);
    if (!k) continue;
    const prev = seen.get(k);
    if (!prev) seen.set(k, { ...p });
    else if (!prev.country_code && p.country_code) prev.country_code = p.country_code;
  }
  return [...seen.values()];
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function personKey(name: string): string {
  return normalize(name, "person").join(" ");
}

function monthsBetween(from: string, to: string): number {
  const [y1, m1, d1] = from.slice(0, 10).split("-").map(Number);
  const [y2, m2, d2] = to.slice(0, 10).split("-").map(Number);
  return (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0);
}

function latest(statements: FinancialStatement[]): FinancialStatement {
  return [...statements].sort((a, b) => b.period_end.localeCompare(a.period_end))[0];
}
