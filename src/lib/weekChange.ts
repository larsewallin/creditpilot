import { formatCurrency } from "@/lib/format";

/** What changed for a customer in the last 7 days, next to a limit proposal (v_customer_week_change). */
export interface WeekChangeRow {
  customer_id: string;
  balance_change: number;
  overdue_change: number;
  payments_7d: number;
  paid_7d: number;
  alerts_7d: number;
  alert_titles: string[];
  score_before: number | null;
  score_now: number | null;
}

const signed = (n: number) => `${n > 0 ? "+" : "−"}${formatCurrency(Math.abs(n))}`;

/** One line per change; "Nothing changed" when the week was quiet. */
export function weekChangeLines(w: WeekChangeRow, companyName?: string): string[] {
  // An alert title without the customer's name, which the card already shows.
  const strip = (t: string) => {
    let x = t.replace(/^[^:]+:\s*/, "");
    if (companyName && x.startsWith(companyName)) x = x.slice(companyName.length).replace(/^[\s:,-]+/, "");
    return x.charAt(0).toUpperCase() + x.slice(1);
  };
  const lines: string[] = [];
  if (Math.abs(w.balance_change) >= 1) lines.push(`Balance ${signed(Number(w.balance_change))}`);
  if (Math.abs(w.overdue_change) >= 1) lines.push(`Overdue ${signed(Number(w.overdue_change))}`);
  lines.push(w.payments_7d > 0 ? `${w.payments_7d} payment${w.payments_7d === 1 ? "" : "s"} received (${formatCurrency(Number(w.paid_7d))})` : "No payments received");
  if (w.score_before != null && w.score_now != null && w.score_before !== w.score_now) lines.push(`Score ${w.score_before} → ${w.score_now}`);
  if (w.alerts_7d > 0) lines.push(`${w.alerts_7d} new high or critical alert${w.alerts_7d === 1 ? "" : "s"}${w.alerts_7d > w.alert_titles.length ? ", including" : ""}: ${w.alert_titles.map(strip).join("; ")}`);
  return lines;
}
