/**
 * 8-K item numbers as risk signals, and how serious each SEC signal is.
 *
 * An 8-K lists the items it reports (EDGAR's submissions API gives them as "2.05,9.01"), which is
 * a cleaner signal than scanning the text: the company itself says what happened.
 */

/** The 8-K items that matter for trade credit, and the signal each raises. */
export const ITEM_SIGNAL: Record<string, string> = {
  "1.03": "bankruptcy_filing",        // Bankruptcy or receivership
  "2.04": "debt_acceleration",        // Triggering events that accelerate a direct financial obligation
  "4.02": "non_reliance_restatement", // Earlier financial statements can no longer be relied on
  "2.05": "exit_costs_layoffs",       // Costs of exit or disposal activities (often layoffs)
  "2.06": "material_impairment",      // Material impairments
  "4.01": "auditor_change",           // Change in the company's auditor
};

/** Signals that make a filing critical; the rest of these are high. Anything else is medium. */
const CRITICAL = new Set(["going_concern_warning", "cash_runway_<3_quarters", "bankruptcy_filing", "debt_acceleration", "non_reliance_restatement"]);
const HIGH = new Set(["covenant_waiver", "CEO_departure", "exit_costs_layoffs", "material_impairment", "auditor_change"]);

/** "2.05,9.01" → ["exit_costs_layoffs"]. Unknown items are ignored. */
export function itemSignals(items: string | string[] | null | undefined): string[] {
  const list = Array.isArray(items) ? items : String(items ?? "").split(",");
  return [...new Set(list.map((i) => ITEM_SIGNAL[i.trim()]).filter(Boolean))];
}

/** The items of a filing as a clean list: "2.05, 9.01" → ["2.05", "9.01"]. */
export function parseItems(items: string | null | undefined): string[] {
  return String(items ?? "").split(",").map((i) => i.trim()).filter((i) => /^\d\.\d\d$/.test(i));
}

export function secSeverity(signals: string[]): "critical" | "high" | "medium" {
  if (signals.some((s) => CRITICAL.has(s))) return "critical";
  if (signals.some((s) => HIGH.has(s))) return "high";
  return "medium";
}

/** An amended filing (8-K/A, 10-K/A, 10-Q/A). */
export const isAmendment = (form: string | null | undefined) => /\/A$/i.test(String(form ?? "").trim());

/**
 * The signals of an amendment that no earlier filing of the same company already raised. An
 * amendment usually corrects or completes a filing already alerted on: only something new in it
 * raises a new event, so one event does not fire twice.
 */
export function newInAmendment(amendment: string[], earlier: string[][]): string[] {
  const seen = new Set(earlier.flat());
  return amendment.filter((s) => !seen.has(s));
}
