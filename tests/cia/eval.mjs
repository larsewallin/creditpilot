#!/usr/bin/env node
// CIA accuracy evaluation against the live demo data (read-only).
//
// Asks the deployed cia-agent ~20 questions a visitor or a credit manager would ask,
// works out the right answer straight from the database (psql, read-only queries) and
// checks the CIA's answer against it: numbers within 0.5 %, names present, wrong names
// absent. Prints every answer in full so a person can read them too.
//
//   SUPABASE_URL=… SUPABASE_ANON_KEY=… CIA_INTERNAL_TEST_SECRET=… DATABASE_URL=… node tests/cia/eval.mjs
//
// Informational: a failed check is a warning in the run's summary, not a failed run
// (no failure emails). EVAL_STRICT=1 makes it exit 1. Run by .github/workflows/cia-eval.yml.

import { execFileSync } from "node:child_process";

const { SUPABASE_URL, SUPABASE_ANON_KEY, CIA_INTERNAL_TEST_SECRET, DATABASE_URL } = process.env;
if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !DATABASE_URL) {
  console.error("Set SUPABASE_URL, SUPABASE_ANON_KEY, DATABASE_URL (and CIA_INTERNAL_TEST_SECRET).");
  process.exit(2);
}

// ── ground truth (read-only SQL) ────────────────────────────────────────────────
function sql(query) {
  return execFileSync("psql", [DATABASE_URL, "-X", "-q", "-tA", "-F", "\t", "-v", "ON_ERROR_STOP=1", "-c",
    `begin read only; ${query}; rollback;`], { encoding: "utf8" })
    .split("\n").filter((l) => l && !/^(BEGIN|ROLLBACK)$/.test(l)).map((l) => l.split("\t"));
}
const one = (q) => sql(q)[0]?.[0];
const col = (q) => sql(q).map((r) => r[0]);

const ACTIVE = "lifecycle_status = 'active'";
// The company's grace days: its stored policy, else CreditPilot's default (5).
const policyGrace = Number(one(`select value->>'grace_days' from company_settings where key = 'policy.payments'`) || 5);
const truth = {
  overdue: Number(one("select total_1_30 + total_31_60 + total_61_90 + total_over_90 from v_ar_aging_portfolio")),
  outstanding: Number(one("select total_outstanding from v_ar_aging_portfolio")),
  overLimit: col(`select company_name from customers where ${ACTIVE} and credit_limit > 0 and current_exposure > credit_limit order by company_name`),
  // At or above the policy's alert level (utilization.high_pct, 80; High risk group 70), as the AR agent alerts.
  nearOnly: col(`select company_name from customers where ${ACTIVE} and credit_limit > 0 and current_exposure <= credit_limit and current_exposure * 100 >= credit_limit * (case when policy_group = 'high_risk' then 70 else 80 end)`),
  under60pct: col(`select company_name from customers where ${ACTIVE} and credit_limit > 0 and current_exposure < 0.6 * credit_limit`),
  top5: col(`select company_name from customers where ${ACTIVE} order by current_exposure desc nulls last limit 5`),
  biggest: one(`select company_name || '|' || current_exposure from customers where ${ACTIVE} order by current_exposure desc nulls last limit 1`),
  customerCount: Number(one(`select count(*) from customers where ${ACTIVE}`)),
  lowest3: col(`select company_name from customers where ${ACTIVE} and credit_rating_score is not null order by credit_rating_score asc, company_name limit 3`),
  over60: col(`select distinct c.company_name from invoices i join customers c on c.id = i.customer_id where c.${ACTIVE} and i.outstanding_amount > 0 and private.app_today() - i.due_date > 60 and i.status::text is distinct from 'pre_petition' order by 1`),
  solenneOverdue: Number(one(`select coalesce(sum(i.outstanding_amount),0) from invoices i join customers c on c.id = i.customer_id where c.company_name ilike 'Solenne%' and i.due_date < private.app_today() and i.outstanding_amount > 0 and i.status::text is distinct from 'pre_petition'`)),
  marlow: sql(`select credit_limit, current_exposure from customers where company_name ilike 'Marlow Industrial Castings%'`)[0]?.map(Number),
  pendingCount: Number(one("select count(*) from pending_actions where status = 'pending' and is_demo")),
  prePetition: col(`select distinct c.company_name from invoices i join customers c on c.id = i.customer_id where i.status = 'pre_petition' and i.outstanding_amount > 0 order by 1`),
  aerospace: Number(one(`select coalesce(sum(current_exposure),0) from customers where ${ACTIVE} and sector = 'Aerospace & Defense'`)),
};
console.log("Ground truth:", JSON.stringify(truth, null, 1), "\n");
// Customer-level facts a user sees on Customers, the customer drawer, AR Aging and Payment Behaviour.
const cust = (name) => sql(`select payment_terms_days, credit_rating_score, credit_rating_raw, credit_rating_previous_score, account_manager, invoicing_currency, credit_limit, current_exposure from customers where company_name ilike '${name}%' limit 1`)[0] ?? [];
const pay = (name) => sql(`select current_avg_days_late, prior_avg_days_late, round(current_on_time_rate * 100, 1), round(all_time_on_time_rate * 100, 1) from v_payment_behaviour_current where company_name ilike '${name}%' limit 1`)[0]?.map(Number) ?? [];
const aging = (name) => sql(`select bucket_1_30, bucket_31_60, bucket_61_90, bucket_over_90, current_amount, total_invoice_count from v_ar_aging_current where company_name ilike '${name}%' limit 1`)[0]?.map(Number) ?? [];
const lastPay = (name) => sql(`select p.payment_date, p.days_early_late from payment_transactions p join customers c on c.id = p.customer_id where c.company_name ilike '${name}%' order by p.payment_date desc limit 1`)[0] ?? [];
const overdueInvoices = (name) => col(`select i.invoice_number from invoices i join customers c on c.id = i.customer_id where c.company_name ilike '${name}%' and i.outstanding_amount > 0 and i.due_date < private.app_today() and i.status::text is distinct from 'pre_petition' order by i.due_date limit 5`);
// Days overdue from the due date, as the AR Aging page and the CIA count them (the stored
// days_overdue column is not kept current).
const oldestOverdue = (name) => Number(one(`select coalesce(max(greatest(private.app_today() - i.due_date, 0)),0) from invoices i join customers c on c.id = i.customer_id where c.company_name ilike '${name}%' and i.outstanding_amount > 0 and i.status::text is distinct from 'pre_petition'`));
const C = {
  marlow: cust("Marlow Industrial Castings"), marlowFye: one(`select financials_fye from customers where company_name ilike 'Marlow Industrial Castings%'`), carrick: cust("Carrick"), calloway: cust("Calloway"), solenne: cust("Solenne"), dunmore: cust("Dunmore"), brennecke: cust("Brennecke"),
  carrickPay: pay("Carrick"), brightwaterPay: pay("Brightwater"), carrickAging: aging("Carrick"), marlowAging: aging("Marlow Industrial Castings"),
  carrickLast: lastPay("Carrick"), marlowOverdue: overdueInvoices("Marlow Industrial Castings"),
  marlowOverdueAmt: Number(one(`select coalesce(sum(i.outstanding_amount),0) from invoices i join customers c on c.id = i.customer_id where c.company_name ilike 'Marlow Industrial Castings%' and i.due_date < private.app_today() and i.outstanding_amount > 0 and i.status::text is distinct from 'pre_petition'`)), marlowOldest: oldestOverdue("Marlow Industrial Castings"),
  eur: Number(one("select coalesce(sum(outstanding_amount),0) from invoices where outstanding_amount > 0 and currency = 'EUR'")),
  germany: Number(one(`select coalesce(sum(current_exposure),0) from customers where ${ACTIVE} and country_code = 'DE'`)),
  portfolioDaysLate: Number(one("select avg_days_early_late from v_payment_behaviour_portfolio")),
  deteriorating: col(`select company_name from v_payment_behaviour_current where deterioration_severity is not null order by company_name`),
  // ── audit 2026-11-23: every OFFICIAL section has a question with its ground truth ──
  erratic: col(`select company_name from v_payment_behaviour_current where volatility_severity is not null order by 1`),
  improving: col(`select company_name from v_payment_behaviour_current where improvement_severity is not null order by 1`),
  convergence: col(`select company_name from fn_multi_signal_convergence(true)`),
  cutCustomers: col(`select distinct c.company_name from pending_actions p join customers c on c.id = p.customer_id where p.status = 'pending' and p.is_demo and p.action_type = 'CREDIT_LIMIT_REDUCTION' and p.proposed_value < p.current_value order by 1`),
  cutTotal: Number(one(`select coalesce(sum(current_value - proposed_value),0) from pending_actions where status = 'pending' and is_demo and action_type = 'CREDIT_LIMIT_REDUCTION' and proposed_value < current_value`)),
  carrickCut: sql(`select p.current_value, p.proposed_value from pending_actions p join customers c on c.id = p.customer_id where c.company_name ilike 'Carrick%' and p.status = 'pending' and p.action_type = 'CREDIT_LIMIT_REDUCTION' limit 1`)[0]?.map(Number) ?? [],
  highRiskScore: col(`select company_name from customers where ${ACTIVE} and credit_rating_score < coalesce((select (value->>'distress_score_below')::int from company_settings where key = 'policy.limit_review'), 25) order by 1`),
  news: col(`select distinct c.company_name from credit_events e join customers c on c.id = e.customer_id where e.is_demo and e.event_type = 'NEWS_EVENT' and e.payload->>'sentiment' = 'negative' and e.created_at > now() - interval '90 days' order by 1`),
  // High or critical alerts of the last 30 days (EVENTS_LIST).
  alerts30: col(`select distinct c.company_name from credit_events e join customers c on c.id = e.customer_id where e.is_demo and e.severity in ('high','critical') and e.created_at > now() - interval '30 days' and c.${ACTIVE} order by 1`),
  // An industry signal is about a sector (payload.sector): every active customer in it is exposed.
  industry: col(`select distinct c.company_name from credit_events e join customers c on c.sector = e.payload->>'sector' or c.id = e.customer_id where e.is_demo and e.event_type = 'INDUSTRY_DOWNTURN' and e.created_at > now() - interval '90 days' and c.${ACTIVE} order by 1`),
  aeroOverdue: Number(one(`select coalesce(sum(bucket_1_30 + bucket_31_60 + bucket_61_90 + bucket_over_90),0) from v_ar_aging_current a join customers c on c.company_name = a.company_name where c.sector = 'Aerospace & Defense' and c.${ACTIVE}`)),
  marlowCarrick: Number(one(`select coalesce(sum(current_exposure),0) from customers where ${ACTIVE} and (company_name ilike 'Marlow Industrial Castings%' or company_name ilike 'Carrick%')`)),
  carrickGroupGrace: Number(one(`select coalesce((select value->'high_risk'->'overrides'->'payments'->>'grace_days' from company_settings where key = 'policy.groups'), '0')`)),
};
console.log("Customer-level truth:", JSON.stringify(C, null, 1), "\n");


// ── asking ──────────────────────────────────────────────────────────────────────
// The last reply in full (follow-up questions, confidence reason) for the checks below.
let last = {};
async function ask(question, previous, history) {
  const r = await fetch(`${SUPABASE_URL}/functions/v1/cia-agent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json", apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      ...(CIA_INTERNAL_TEST_SECRET ? { "x-internal-test-secret": CIA_INTERNAL_TEST_SECRET } : {}),
    },
    body: JSON.stringify({ mode: "question", question, ...(previous ? { previous_question: previous } : {}), ...(history ? { history } : {}) }),
  });
  const d = await r.json().catch(() => ({}));
  last = d;
  // Citation numbers ([1], [2]…) are links on the page; the checks read the words.
  return String(d.answer ?? d.error ?? `HTTP ${r.status}`).replace(/\[\d{1,3}\]/g, "");
}

// ── checks ──────────────────────────────────────────────────────────────────────
/** Every number written in the answer, with "M"/"million"/"k" expanded. */
function numbersIn(text) {
  const out = [];
  for (const m of text.matchAll(/\$?\s?(\d[\d,]*(?:\.\d+)?)\s*(million|mn|m|thousand|k|bn|billion)?\b/gi)) {
    let n = Number(m[1].replace(/,/g, ""));
    const u = (m[2] ?? "").toLowerCase();
    if (u === "million" || u === "mn" || u === "m") n *= 1e6;
    else if (u === "thousand" || u === "k") n *= 1e3;
    else if (u === "bn" || u === "billion") n *= 1e9;
    out.push(n);
  }
  return out;
}
const hasNumber = (text, want) => numbersIn(text).some((n) => Math.abs(n - want) <= Math.max(Math.abs(want) < 100 ? 0.6 : 1, Math.abs(want) * 0.005));
const key = (name) => name.replace(/\b(Inc|Corp|Corporation|Ltd|LLC|Company|Group|Holding|Co)\b\.?/gi, "").split(/[\s(,-]+/).filter(Boolean)[0];
const mentions = (text, name) => text.toLowerCase().includes(key(name).toLowerCase());

// An advice answer: facts first, then next steps; nothing CreditPilot cannot act on unless asked;
// follow-ups it can answer; a confidence reason without internal names.
const TIER3 = /collateral|guarantee|letter of credit|credit insurance|bank (?:data|statements?)/i;
function advice(a, { asksTier3 = false } = {}) {
  const related = (last.relatedQuestions ?? []).join(" | ");
  return [
    !/^\W*I don't have/i.test(a) || "opens with what is missing",
    /suggested next steps/i.test(a) || "no Suggested next steps",
    asksTier3 || !TIER3.test(a) || "raises something CreditPilot does not track (not asked)",
    !TIER3.test(related) || `follow-up it cannot answer: ${related}`,
    !/OFFICIAL|TABLE\b|tier\b/.test(last.confidence_reason ?? "") || `internal names in the confidence reason: ${last.confidence_reason}`,
  ];
}

const CASES = [
  { q: "What is our total overdue AR?", check: (a) => [hasNumber(a, truth.overdue) || `total overdue ${truth.overdue} not in answer`] },
  { q: "How much do customers owe us in total?", check: (a) => [hasNumber(a, truth.outstanding) || `total outstanding ${truth.outstanding} not in answer`] },
  { q: "Which customers are over their credit limit?", check: (a) => [
      ...truth.overLimit.map((n) => mentions(a, n) || `${n} (over limit) missing`),
    ] },
  { q: "Who is my biggest exposure?", check: (a) => {
      const [name, amt] = truth.biggest.split("|");
      return [mentions(a, name) || `${name} not named`, hasNumber(a, Number(amt)) || `${amt} not in answer`];
    } },
  { q: "List my five largest exposures.", check: (a) => truth.top5.map((n) => mentions(a, n) || `${n} (top 5) missing`) },
  { q: "How many customers do we have?", check: (a) => [hasNumber(a, truth.customerCount) || `customer count ${truth.customerCount} not in answer`] },
  { q: "Which three customers have the lowest credit scores?", check: (a) => truth.lowest3.map((n) => mentions(a, n) || `${n} (lowest score) missing`) },
  { q: "Which customers have invoices more than 60 days overdue?", check: (a) => truth.over60.map((n) => mentions(a, n) || `${n} (61+ days) missing`) },
  { q: "How much does Solenne owe us that is overdue?", check: (a) => [hasNumber(a, truth.solenneOverdue) || `Solenne overdue ${truth.solenneOverdue} not in answer`] },
  { q: "What is Marlow Industrial Castings' credit limit and current balance?", check: (a) => truth.marlow ? [
      hasNumber(a, truth.marlow[0]) || `limit ${truth.marlow[0]} missing`, hasNumber(a, truth.marlow[1]) || `balance ${truth.marlow[1]} missing`] : [] },
  { q: "How many proposed actions are waiting for approval?", check: (a) => [hasNumber(a, truth.pendingCount) || `pending count ${truth.pendingCount} not in answer`] },
  { q: "Which customers are in bankruptcy?", check: (a) => truth.prePetition.map((n) => mentions(a, n) || `${n} (pre-petition) missing`) },
  { q: "What is our total exposure to the aerospace sector?", check: (a) => [hasNumber(a, truth.aerospace) || `aerospace exposure ${truth.aerospace} not in answer`] },
  // ── Customer level: what a user sees on Customers, AR Aging and Payment Behaviour ──
  { q: "What are Marlow Industrial Castings' payment terms?", check: (a) => [hasNumber(a, Number(C.marlow[0])) || `terms ${C.marlow[0]} days missing`] },
  { q: "What is Calloway Defense Systems' credit score and rating?", check: (a) => [
      hasNumber(a, Number(C.calloway[1])) || `score ${C.calloway[1]} missing`, !C.calloway[2] || a.replace(/\u2212/g, "-").includes(C.calloway[2]) || `rating ${C.calloway[2]} missing`] },
  { q: "What was Solenne's previous credit score, and what is it now?", check: (a) => [
      hasNumber(a, Number(C.solenne[3])) || `previous score ${C.solenne[3]} missing`, hasNumber(a, Number(C.solenne[1])) || `score ${C.solenne[1]} missing`] },
  { q: "Who is the account manager for Dunmore?", check: (a) => [!C.dunmore[4] || a.includes(C.dunmore[4].split(" ")[0]) || `account manager ${C.dunmore[4]} missing`] },
  { q: "What currency does Brennecke Antriebstechnik invoice in?", check: (a) => [!C.brennecke[5] || a.includes(C.brennecke[5]) || /euro/i.test(a) || `currency ${C.brennecke[5]} missing`] },
  { q: "How late does Carrick Process Equipment pay now compared with before?", check: (a) => [
      hasNumber(a, C.carrickPay[0]) || `current avg days late ${C.carrickPay[0]} missing`, hasNumber(a, C.carrickPay[1]) || `prior ${C.carrickPay[1]} missing`] },
  { q: "What is Brightwater Retail Fixtures' on-time payment rate?", check: (a) => [
      hasNumber(a, C.brightwaterPay[2]) || hasNumber(a, C.brightwaterPay[3]) || `on-time rate ${C.brightwaterPay[2]}% (recent) or ${C.brightwaterPay[3]}% (all time) missing`] },
  { q: "When did Carrick Process Equipment last pay us, and how late was it?", check: (a) => [
      (C.carrickLast[0] && (a.includes(C.carrickLast[0]) || a.includes(new Date(C.carrickLast[0]).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" })))) || `last payment ${C.carrickLast[0]} missing`,
      hasNumber(a, Math.abs(Number(C.carrickLast[1]))) || `days late ${C.carrickLast[1]} missing`] },
  { q: "Show Carrick Process Equipment's AR aging by bucket.", check: (a) => C.carrickAging.slice(0, 4).filter((v) => v > 0).map((v) => hasNumber(a, v) || `bucket ${v} missing`) },
  { q: "How many open invoices does Marlow Industrial Castings have, and how overdue is the oldest?", check: (a) => [
      hasNumber(a, C.marlowAging[5]) || `invoice count ${C.marlowAging[5]} missing`, hasNumber(a, C.marlowOldest) || `oldest ${C.marlowOldest} days missing`] },
  { q: "How much does Marlow Industrial Castings owe us that is past due?", check: (a) => [hasNumber(a, C.marlowOverdueAmt) || `Marlow Industrial Castings overdue ${C.marlowOverdueAmt} missing`] },
  { q: "List Marlow Industrial Castings' overdue invoices.", check: (a) => C.marlowOverdue.map((n) => a.includes(n) || `invoice ${n} missing`) },
  { q: "What is Marlow Industrial Castings' credit utilization?", check: (a) => [hasNumber(a, Math.round(Number(C.marlow[7]) / Number(C.marlow[6]) * 1000) / 10) || hasNumber(a, Math.round(Number(C.marlow[7]) / Number(C.marlow[6]) * 100)) || "utilization missing"] },
  { q: "What is our total exposure to customers in Germany?", check: (a) => [hasNumber(a, C.germany) || `Germany exposure ${C.germany} missing`] },
  { q: "On average, how many days late do customers pay?", check: (a) => [hasNumber(a, C.portfolioDaysLate) || (C.portfolioDaysLate < 0 && hasNumber(a, -C.portfolioDaysLate) && /early/i.test(a)) || `portfolio avg ${C.portfolioDaysLate} missing`] },
  { q: "Which customers' payments are getting worse?", check: (a) => C.deteriorating.map((n) => mentions(a, n) || `${n} (deteriorating) missing`) },
  { q: "Which customers are flagged by three or more agents?", check: () => [] },
  { q: "Should we be worried about Calloway Defense Systems?", check: () => [] },
  { q: "Tell me about Acme Widgets Corp", check: (a) => [/don'?t have (?:that |any )?information|don'?t have (?:a|any) customer|not (?:in|among) (?:our|the) (?:portfolio|customers)/i.test(a) || "should say it has no information",
      !/please let me know|could you (?:share|provide)/i.test(a) || "asks the user for information"] },
  { q: "What is our FX exposure by currency?", check: (a) => [hasNumber(a, C.eur) || `EUR open receivables ${C.eur} (USD) missing`] },
  { q: "Which customers improved recently?", check: () => [] },
  // ── Advice: answer first, then Suggested next steps CreditPilot can act on ──
  { q: "What should I do about Brightwater Retail Fixtures?", check: (a) => advice(a) },
  { q: "Should we extend Marlow Industrial Castings' payment terms to 60 days? Do we need collateral?", check: (a) => [
      ...advice(a, { asksTier3: true }),
      // Ask for the latest accounts only where none are on file (Marlow's are recent).
      !!C.marlowFye || /financial|accounts/i.test(a) || "should suggest asking for Marlow Industrial Castings' latest accounts (none on file)"] },
  { q: "Can we raise Calloway Defense Systems' credit limit?", check: (a) => advice(a) },
  { q: "Is Carrick Process Equipment safe to extend more credit to?", check: (a) => advice(a) },
  { q: "Should we approve the proposed actions for Solenne?", check: (a) => advice(a) },
  { q: "Do we have credit insurance on Dunmore?", check: (a) => [
      !/^\W*I don't have/i.test(a) || "opens with what is missing", /insurance/i.test(a) || "should say credit insurance is not tracked"] },
  // A thread: the earlier turns go with the question, so "their" means the customer asked about.
  { q: "Is that more than their limit allows for?", history: [{ question: "What is Marlow Industrial Castings' current balance?", answer: `Marlow Industrial Castings' current balance is $${Number(C.marlow[7]).toLocaleString("en-US")}.` }],
    check: (a) => [/marlow/i.test(a) || "lost the customer from the thread", hasNumber(a, Number(C.marlow[6])) || "no credit limit",
      !/^\W*yes\b/i.test(a) || "says yes: the balance is under the limit",
      (last.customers ?? []).some((c) => /marlow/i.test(c.company_name)) || "no customer for the actions under the answer"] },
  // Charts are computed in code from the rows read: one named customer gets its payment trend.
  { q: "How late does Marlow Industrial Castings pay now compared with before?", check: () => [
      (last.charts ?? []).some((c) => /days late/.test(c.title) && c.rows.length === 2) || "no payment-trend chart"] },
  // Scores on CreditPilot's scale (founder 2026-11-19): 58 is Adequate, not a reason to cut a limit;
  // an agency's watch is a long-term view, not a reason on its own.
  { q: "Should I reduce Dunmore Machine Tool's credit limit?", check: (a) => [
      /adequate/i.test(a) || `${C.dunmore[1]}/100 not described as Adequate`,
      !new RegExp(`${C.dunmore[1]}[^.\\n]{0,60}\\b(elevated|weak|poor|high|concerning)\\b`, "i").test(a) || `calls a ${C.dunmore[1]} score risky`,
      !/negative watch[^.\n]{0,80}\b(reason|justif|warrant)/i.test(a) || "uses the agency watch as a reason"] },
  // ── CIA v2: live web research next to the ledger, each web fact cited to its page ──
  // The demo companies are fictional, so the web question is about a market, not a customer.
  { q: "Where are steel prices heading, and which of our customers are exposed?", check: (a) => [
      /\$[\d,.]+/.test(a) || "no exposure figure from our data",
      ...C.industry.map((n) => mentions(a, n) || `${n} (flagged by the industry agent) missing`),
      // Web research is off in the public demo (founder 2026-11-24); EXPECT_WEB=1 where it is on.
      !process.env.EXPECT_WEB || (last.sources ?? []).some((s) => s.source_type === "web" && /^https?:/.test(s.url ?? "")) || "no web page cited",
      (last.sources ?? []).every((s, i) => s.n === i + 1) || "citation numbers out of order"] },
  // A follow-up that names no company carries the earlier question's company over.
  { q: "And how do they pay?", previous: "What is Marlow Industrial Castings' credit limit and current balance?", check: (a) => [
      /marlow/i.test(a) || "lost the company from the earlier question", /on.?time|late|days/i.test(a) || "no payment facts"] },
  { q: "Summarize the portfolio's credit risk in three sentences.", check: () => [] },
  // ── Audit 2026-11-23: one question per computed section, each with its ground truth ──
  // The ranked list: bankruptcy first, then High risk scores, then pending limit cuts; every one named.
  { q: "Which customers have the highest credit risk right now?", check: (a) => {
      const first = (n) => a.toLowerCase().indexOf(key(n).toLowerCase());
      // Bankruptcy comes before everyone else in the list (2026-11-23: Larkspur, score 64, was named first).
      const order = [...new Set([...C.highRiskScore, ...C.cutCustomers])].filter((n) => !truth.prePetition.includes(n));
      return [
        ...[...truth.prePetition, ...C.highRiskScore, ...C.cutCustomers].map((n) => mentions(a, n) || `${n} missing`),
        ...truth.prePetition.flatMap((b) => order.map((n) => first(b) < first(n) || `${b} (bankruptcy) not before ${n}`)),
      ];
    } },
  { q: "Are any customers approaching their credit limits?", check: (a) => [
      ...[...truth.overLimit, ...truth.nearOnly].map((n) => mentions(a, n) || `${n} (at or over the alert level) missing`),
      ...truth.under60pct.map((n) => !mentions(a, n) || `${n} (under 60% of its limit) named`)] },
  { q: "Which customers are flagged by multiple agents?", check: (a) => C.convergence.length
      ? C.convergence.map((n) => mentions(a, n) || `${n} (flagged by 2+ agents) missing`)
      : [!/\$|flagged by (?:two|three|\d)/i.test(a) || "names customers but none is flagged by two agents"] },
  { q: "Which customers pay erratically?", check: (a) => C.erratic.map((n) => mentions(a, n) || `${n} (erratic) missing`) },
  { q: "Which customers are paying earlier than before?", check: (a) => C.improving.map((n) => mentions(a, n) || `${n} (improving) missing`) },
  { q: "How much would the proposed limit cuts lower our credit limits by in total?", check: (a) => [hasNumber(a, C.cutTotal) || `total cut ${C.cutTotal} missing`] },
  { q: "Why is a credit limit cut proposed for Carrick Process Equipment?", check: (a) => C.carrickCut.length ? [
      hasNumber(a, C.carrickCut[1]) || `proposed limit ${C.carrickCut[1]} missing`, hasNumber(a, C.carrickCut[0]) || `current limit ${C.carrickCut[0]} missing`] : [] },
  { q: "Which customers had high or critical alerts in the last 30 days?", check: (a) => C.alerts30.map((n) => mentions(a, n) || `${n} (alert) missing`) },
  { q: "Which customers have recent negative news?", check: (a) => C.news.map((n) => mentions(a, n) || `${n} (news) missing`) },
  // A whole sector (22 customers in the demo): the count and the combined balance, not every name.
  // Founder 2026-11-24: the steel-exposed customers' scores were said to be missing.
  { q: "How many of the steel-exposed customers have credit scores below 55?", check: (a) => {
      const weak = col(`select company_name from customers where ${ACTIVE} and sector = 'Industrial Manufacturing' and credit_rating_score < 55 order by 1`);
      return [hasNumber(a, weak.length) || `count ${weak.length} missing`, ...weak.map((n) => mentions(a, n) || `${n} missing`),
        !/(?:does not|doesn't|do not) (?:provide|include|have)[^.]*scores?/i.test(a) || "says the scores are missing"]; } },
  { q: "Which customers are exposed to an industry downturn?", check: (a) => {
      const total = Number(one(`select coalesce(sum(current_exposure),0) from customers where ${ACTIVE} and company_name = any(array[${C.industry.map((n) => `'${n.replace(/'/g, "''")}'`).join(",") || "''"}])`));
      return [hasNumber(a, C.industry.length) || `count ${C.industry.length} missing`, hasNumber(a, total) || `combined balance ${total} missing`]; } },
  { q: "What is total overdue AR in the aerospace sector?", check: (a) => [hasNumber(a, C.aeroOverdue) || `aerospace overdue ${C.aeroOverdue} missing`] },
  { q: "What is the combined exposure of Marlow Industrial Castings and Carrick Process Equipment?", check: (a) => [hasNumber(a, C.marlowCarrick) || `combined ${C.marlowCarrick} missing`] },
  { q: "How many days late can Carrick Process Equipment pay and still count as on time?", check: (a) => [
      hasNumber(a, C.carrickGroupGrace) || /no grace|not (?:a single|one) day|due date itself|on or before/i.test(a) || `High risk grace ${C.carrickGroupGrace} days missing`, /high.?risk/i.test(a) || "does not say Carrick is in the High risk group"] },
  { q: "How much EUR exposure do we have with Brennecke Antriebstechnik?", check: (a) => {
      const own = Number(one(`select coalesce(sum(i.outstanding_amount),0) from invoices i join customers c on c.id = i.customer_id where c.company_name ilike 'Brennecke%' and i.currency = 'EUR' and i.outstanding_amount > 0`));
      return [hasNumber(a, own) || `Brennecke's own EUR amount ${own} missing`]; } },
  { q: "Which customers' financial statements are out of date?", check: () => [] },
  { q: "Where do our customers' credit scores come from?", check: () => [] },
  // Founder 2026-11-30: answered "CreditPilot does not identify the provider", with no score.
  { q: "What is Marlow Industrial Castings' current credit score source and rating agency?", check: (a) => {
      const sc = Number(one(`select credit_rating_score from customers where company_name ilike 'Marlow Industrial Castings%' limit 1`));
      return [hasNumber(a, sc) || `score ${sc} missing`, /settings|credit score source/i.test(a) || "does not say where score sources are set",
        !/does not (?:identify|name|specify)|doesn't (?:identify|name|specify)/i.test(a) || "says CreditPilot does not identify the source",
        (last.charts ?? []).length === 0 || "shows payment or limit charts for a score question"]; } },
  { q: "What country risks affect our portfolio?", check: () => [] },
  // ── Trade Credit Policy: the CIA states the company's own rule with its value ──
  { q: "How many days late can a customer pay and still count as on time?", check: (a) => [
      hasNumber(a, policyGrace) || `grace days ${policyGrace} not in answer`, /polic/i.test(a) || "does not say it is the company's policy"] },
  { q: "When does an overdue balance raise an alert?", check: (a) => [
      /1,000|\$1k|1000/i.test(a) || "minimum amount not in answer", /2\s?%/.test(a) || "share of limit not in answer"] },
];

import { appendFileSync } from "node:fs";
// ── Phase 1, free: the facts handed to the model (founder 2026-11-24: an audit must not cost
// money). For every question, the CIA returns the data and computed lists it would answer from,
// without the answer call; each fact the question needs must be in them. This is where most
// errors were (thresholds, rankings, a currency total): checked on every run at no cost.
async function askContext(question, previous, history) {
  const r = await fetch(`${SUPABASE_URL}/functions/v1/cia-agent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, "x-internal-test-secret": CIA_INTERNAL_TEST_SECRET ?? "" },
    body: JSON.stringify({ mode: "question", context_only: true, question, ...(previous ? { previous_question: previous } : {}), ...(history ? { history } : {}) }),
  });
  const d = await r.json().catch(() => ({}));
  if (typeof d.context !== "string") return null;
  return [d.context, ...Object.values(d.lists ?? {})].join("\n\n");
}
let factFailed = 0;
const factSummary = [];
// A check whose answer key is empty passes whatever the CIA says (2026-11-24: the news key asked
// for an event type that does not exist, so the news question was never really checked). These
// keys are never empty in the demo; an empty one is a broken test.
for (const [k, v] of Object.entries({ news: C.news, industry: C.industry, alerts30: C.alerts30, cutCustomers: C.cutCustomers,
  deteriorating: C.deteriorating, improving: C.improving, convergence: C.convergence, highRiskScore: C.highRiskScore,
  prePetition: truth.prePetition, overLimit: truth.overLimit, nearOnly: truth.nearOnly })) {
  if (!Array.isArray(v) || v.length === 0) { factFailed++; factSummary.push(`- ✗ answer key "${k}" is empty: the test checks nothing`); console.log(`::warning::CIA eval: answer key "${k}" is empty`); }
}
for (const c of CASES) {
  const ctx = await askContext(c.q, c.previous, c.history);
  if (ctx === null) { factFailed++; factSummary.push(`- ✗ ${c.q}: no data returned`); continue; }
  last = {};
  let problems;
  try { problems = c.check(ctx).filter((x) => x !== true && /missing|not in answer/.test(String(x))); } catch { problems = []; }
  if (problems.length) { factFailed++; factSummary.push(`- ✗ ${c.q}: ${problems.join("; ")}`); console.log(`::warning::CIA facts: "${c.q}": ${problems.join("; ")}`); }
}
console.log(`\nFacts handed to the model: ${CASES.length - factFailed}/${CASES.length} questions have every fact they need (free)`);

// ── Phase 2, paid: live answers for a sample (EVAL_LIVE=all for every question). The sample
// moves on each week, so every question is answered live every few weeks.
const LIVE = process.env.EVAL_LIVE === "all" ? CASES.length : Number(process.env.EVAL_LIVE ?? 15);
const week = Math.floor(Date.now() / (7 * 86400e3));
const start = (week * LIVE) % CASES.length;
// EVAL_ONLY: a few words from the question(s) to answer live, e.g. to check one fix for ~2 cents.
const ONLY = process.env.EVAL_ONLY ? new RegExp(process.env.EVAL_ONLY.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null;
const liveCases = ONLY ? CASES.filter((c) => ONLY.test(c.q)) : LIVE >= CASES.length ? CASES : [...CASES, ...CASES].slice(start, start + LIVE);
let spent = 0;
let failed = 0;
const summary = [];
const followUps = new Map(); // normalised → { q, from: { question, answer } }
for (const [i, c] of liveCases.entries()) {
  const answer = await ask(c.q, c.previous, c.history);
  spent += Number(last.usage?.est_cost_usd ?? 0);
  for (const f of last.relatedQuestions ?? []) {
    const k = String(f).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (k && !followUps.has(k) && !CASES.some((x) => x.q.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() === k)) followUps.set(k, { q: String(f), from: { question: c.q, answer } });
  }
  // Every answer: no database field names or demo labels shown to the user (2026-11-23: a
  // spliced list printed "credit_score=64/100, scenario=payment_issues").
  const raw = answer.match(/\b[a-z]+(?:_[a-z]+)+=|\bscenario\b/);
  const problems = [...c.check(answer), raw ? `shows a raw field: ${raw[0]}` : true].filter((x) => x !== true);
  if (/\[(OFFICIAL|[CIPNFEUM]\d+)/.test(answer)) problems.push("internal tag shown in the answer");
  else if (/\[(?!\d{1,3}\])[^\]]+\](?!\()/.test(answer)) problems.push("bracketed text in the answer (looks like a citation label)");
  failed += problems.length ? 1 : 0;
  if (problems.length) { console.log(`::warning::CIA eval: "${c.q}": ${problems.join("; ")}`); summary.push(`- ✗ ${c.q}: ${problems.join("; ")}`); }
  console.log(`\n── ${i + 1}. ${c.q}  ${problems.length ? "✗ " + problems.join("; ") : c.check.length || problems.length ? "✓" : "(read)"}`);
  console.log(answer);
}
console.log(`\n${liveCases.length - failed}/${liveCases.length} live answers passed their checks`);

// ── Follow-up audit (founder 2026-11-24: "make sure most of the follow-up questions the CIA is
// suggesting are audited"). Every follow-up suggested above is asked (up to FOLLOWUP_MAX). A
// question about one named customer, or about a portfolio figure, is matched to the facts it
// asks for and checked against the database; every follow-up also gets the general checks: it
// must be answerable (no "I don't have that information"), no placeholder, no invented company.
const FOLLOWUP_MAX = Number(process.env.FOLLOWUP_MAX ?? (process.env.EVAL_ONLY ? 0 : 10));
const allCustomers = col(`select company_name from customers where ${ACTIVE}`);
const named = (q) => allCustomers.filter((n) => new RegExp(`\\b${key(n)}\\b`, "i").test(q));
const pct1 = (a, b) => Math.round((a / b) * 1000) / 10;
const either = (a, wants, label) => wants.some((w) => Number.isFinite(w) && hasNumber(a, w)) || `${label} (${wants.filter(Number.isFinite).join(" or ")}) missing`;
function factsFor(q) {
  const checks = [];
  const add = (topic, fn) => checks.push({ topic, fn });
  const names = named(q);
  if (names.length === 1) {
    const n = names[0], k = key(n);
    const [terms, score, , prevScore, , , limit, exposure] = cust(k).map((x, i) => (i === 2 || i === 4 || i === 5 ? x : Number(x)));
    const ag = aging(k), py = pay(k);
    const overdue = ag.length ? ag[0] + ag[1] + ag[2] + ag[3] : 0;
    const cut = sql(`select p.current_value, p.proposed_value from pending_actions p join customers c on c.id = p.customer_id where c.company_name = '${n.replace(/'/g, "''")}' and p.status = 'pending' and p.action_type = 'CREDIT_LIMIT_REDUCTION' limit 1`)[0]?.map(Number);
    const inBankruptcy = truth.prePetition.includes(n);
    if (/bankrupt|chapter 11|pre.?petition/i.test(q)) add("bankruptcy", (a) => inBankruptcy ? (/bankrupt|chapter 11/i.test(a) || "does not say it is in bankruptcy") : (!/\b(?:is|filed for) (?:in )?(?:bankrupt|chapter 11)/i.test(a) || "says it is in bankruptcy"));
    else if (/over ?due|past ?due|late invoices|\bar aging\b|aging (?:breakdown|details|issues)|open invoices?|open ar\b/i.test(q)) add("overdue", (a) => overdue > 0 ? either(a, [overdue], "overdue amount") : (/\bno\b[^.]{0,40}\b(?:overdue|past ?due)|nothing (?:is )?(?:overdue|past ?due)|not (?:overdue|past ?due)|all (?:\w+ )?(?:invoices )?(?:are )?current|\$0\b/i.test(a) || "does not say nothing is overdue"));
    if (/limit (?:use|utili[sz])|utili[sz]ation|% of (?:its |their )?limit|close to (?:its |their )?limit|headroom/i.test(q) && limit > 0) add("limit use", (a) => either(a, [pct1(exposure, limit), limit - exposure], "limit use or headroom"));
    else if (/\b(?:owe|balance|outstanding)\b|\bexposure\b(?! limit)/i.test(q) && !/over ?due|past ?due|aging/i.test(q) && !inBankruptcy) add("balance", (a) => either(a, [exposure], "balance"));
    if (/\b(?:cut|reduc\w*|lower\w*|propos\w*|pending|approv\w*)\b/i.test(q) && !/^\s*why\b/i.test(q) && cut) add("proposal", (a) => either(a, [cut[1]], "proposed limit"));
    else if (/credit limit|exposure limit/i.test(q) && !/should|raise|increase|extend/i.test(q)) add("limit", (a) => either(a, [limit], "credit limit"));
    // A currency amount for this customer: its own open invoices in that currency.
    const ccy = q.match(/\b(EUR|GBP|JPY)\b/)?.[1];
    if (ccy) { const own = Number(one(`select coalesce(sum(i.outstanding_amount),0) from invoices i join customers c on c.id = i.customer_id where c.company_name = '${n.replace(/'/g, "''")}' and i.currency = '${ccy}' and i.outstanding_amount > 0`)); if (own > 0) add("currency amount", (a) => either(a, [own], `${ccy} open amount`)); }
    if (/\bgrace\b|count(?:s|ed)? as on.?time/i.test(q)) add("grace", (a) => { const g = graceOf(n); return g === 0 ? (hasNumber(a, 0) || /no grace|on or before|due date itself/i.test(a) || "grace days 0 missing") : either(a, [g], "grace days"); });
    else if (/on.?time/i.test(q) && py.length) add("on-time rate", (a) => either(a, [py[2], py[3]], "on-time rate"));
    else if (!/^\s*(?:should|can|could|would|do) (?:we|i)\b/i.test(q) && /payment history|paid (?:on time|late)|days? late|how late|days to pay|payment (?:trend|behaviou?r|speed|timing|pattern)|paying (?:later|slower|faster|earlier)|pays? (?:later|slower)/i.test(q) && py.length) add("days late", (a) => either(a, [py[0], py[1], Math.abs(py[0]), Math.abs(py[1])], "average days late, now or before"));
    if (/\b(?:score|rating)\b/i.test(q) && !/^(?:(?!\bscore\b).)*\b(?:source|provider)\b|where (?:does|do)|who (?:rates|scores)|financial statements|how old/i.test(q) && Number.isFinite(score)) add("score", (a) => either(a, [score], "credit score"));
  } else if (names.length === 0) {
    if (/total overdue|how much is overdue|portfolio'?s? overdue/i.test(q) && !/beyond|over \d|more than|excluding|aging/i.test(q) && !/\d+\s*(?:–|-|to)\s*\d+ days|by (?:customer|sector|country|currency)|which/i.test(q)) add("portfolio overdue", (a) => either(a, [truth.overdue], "total overdue"));
    if (!/aging|beyond|overdue|excluding|days/i.test(q) && /total (?:exposure|outstanding|receivables?|ar\b)|how much (?:do|are) (?:customers|we) (?:owe|owed)/i.test(q) && !/\b(?:to|in|for|by|across|which)\b (?:the |our )?(?!portfolio)\w/i.test(q.replace(/^.*?total (?:exposure|outstanding|receivables?|ar)/i, ""))) add("portfolio outstanding", (a) => either(a, [truth.outstanding, truth.outstanding + prePetitionTotal], "total outstanding"));
    const list = (topic, re, want) => re.test(q) && add(topic, (a) => want.map((n) => mentions(a, n) || `${n} missing`));
    list("over limit", /over (?:their |its )?(?:credit )?limits?/i, truth.overLimit);
    list("multi-agent", /multiple agents|several agents|more than one agent|converg/i, C.convergence);
    list("paying later", /paying (?:later|slower)|payments? (?:are )?(?:getting )?worse|deteriorat/i, C.deteriorating);
    list("paying earlier", /paying (?:earlier|faster)|improv/i, C.improving);
    list("erratic", /erratic|volatil|unpredictabl/i, C.erratic);
    list("bankruptcy", /bankrupt|chapter 11/i, truth.prePetition);
    list("negative news", /negative news|news/i, C.news);
    list("limit cuts", /limit cuts?|proposed (?:cuts|reductions)|waiting for approval|pending (?:actions|approvals)/i, C.cutCustomers);
  }
  return { names, checks };
}

const prePetitionTotal = Number(one(`select coalesce(sum(outstanding_amount),0) from invoices where status = 'pre_petition' and outstanding_amount > 0`));
// A customer's grace days: its group's override, else the company's.
const graceOf = (n) => Number(one(`select coalesce((select s.value->c.policy_group->'overrides'->'payments'->>'grace_days' from company_settings s where s.key = 'policy.groups'), '${policyGrace}') from customers c where c.company_name = '${n.replace(/'/g, "''")}'`));
const fuSummary = [];
let fuAudited = 0, fuFailed = 0, fuAsked = 0;
const topics = {};
// Asked as the page asks a clicked follow-up: in the thread of the answer that suggested it.
for (const { q, from } of [...followUps.values()].slice(0, FOLLOWUP_MAX)) {
  const answer = await ask(q, undefined, [from]);
  spent += Number(last.usage?.est_cost_usd ?? 0);
  // "these", "that $7,057,000", "the other six": the facts come from the earlier answer, not the portfolio.
  const relative = /\b(?:these|those|that|this|other|remaining|them|their)\b/i.test(q);
  fuAsked++;
  const { names, checks } = relative && named(q).length === 0 ? { names: [], checks: [] } : factsFor(q);
  const problems = [];
  if (/I don't have that information|I don.t have (?:data|information) on/i.test(answer)) problems.push("suggested a follow-up the CIA then could not answer");
  if (/\{\{/.test(answer)) problems.push("placeholder in the answer");
  if (/used up its AI budget|daily limit of live answers/i.test(answer)) problems.push("not answered (AI limit)");
  const raw = answer.match(/\b[a-z]+(?:_[a-z]+)+=|\bscenario\b/);
  if (raw) problems.push(`shows a raw field: ${raw[0]}`);
  const invented = [...new Set([...q.matchAll(/\b([A-Z][\w&-]+(?: [A-Z][\w&-]+){0,3}) (?:Inc|Corp|GmbH|Ltd|LLC|plc|AG|KK)\b/g)].map((m) => m[1]))]
    .filter((n) => !allCustomers.some((c) => n.toLowerCase().endsWith(c.split(/ (?:Inc|Corp|GmbH|Ltd|LLC|plc|AG|KK|Co)\b/)[0].toLowerCase())));
  if (invented.length) problems.push(`follow-up names a company that is not a customer: ${invented.join(", ")}`);
  for (const c of checks) {
    topics[c.topic] = (topics[c.topic] ?? 0) + 1;
    const r = c.fn(answer);
    for (const x of [r].flat()) if (x !== true) problems.push(`${c.topic}: ${x}`);
  }
  if (checks.length) fuAudited++;
  if (problems.length) { fuFailed++; console.log(`::warning::CIA follow-up: "${q}": ${problems.join("; ")}`); fuSummary.push(`- ✗ ${q}: ${problems.join("; ")}`); }
  console.log(`\n── F${fuAsked}. ${q}  ${problems.length ? "✗ " + problems.join("; ") : checks.length ? `✓ (${checks.map((c) => c.topic).join(", ")})` : "✓ general checks only"}${names.length > 1 ? ` [${names.length} customers named]` : ""}`);
  console.log(answer);
}
const fuLine = `${fuAsked} of ${followUps.size} suggested follow-ups asked; ${fuAudited} checked against the data (${fuAsked ? Math.round((fuAudited / fuAsked) * 100) : 0}%), all ${fuAsked} given the general checks; ${fuAsked - fuFailed}/${fuAsked} passed. Facts checked: ${Object.entries(topics).map(([t, n]) => `${t} ${n}`).join(", ") || "none"}`;
console.log(`\n${fuLine}`);
console.log(`Estimated cost of this run's live answers: $${spent.toFixed(2)}`);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Facts handed to the model (free): ${CASES.length - factFailed}/${CASES.length}\n\n${factSummary.join("\n") || "Every question has the facts it needs."}\n\n## Live answers: ${liveCases.length - failed}/${liveCases.length} passed (estimated cost $${spent.toFixed(2)})\n\n${summary.join("\n") || "All checks passed."}\n\n## Follow-up audit\n\n${fuLine}\n\n${fuSummary.join("\n") || "All follow-ups passed."}\n\nEvery answer is in the job log.\n`);
}
process.exit((failed || fuFailed || factFailed) && process.env.EVAL_STRICT === "1" ? 1 : 0);
