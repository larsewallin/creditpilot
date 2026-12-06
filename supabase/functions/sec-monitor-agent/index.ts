/**
 * SEC Filing Monitor Agent — supabase/functions/sec-monitor-agent/index.ts
 *
 * Actively fetches and analyses recent SEC filings for all monitored customers
 * via the SEC EDGAR API (free, no API key required). Detects risk signals in
 * filing text and writes credit_events for the CIA agent to synthesise.
 *
 * Request body: { triggered_by?: string }
 * Response:     { run_id: string, status: "completed" }
 *
 * Tables read:  sec_monitoring (with customers join), sec_filings (dedup check)
 * Tables written: sec_filings, credit_events, agent_messages, agent_runs,
 *                 sec_monitoring (last_checked_at, alert_triggered, alert_date, risk_signals_detected)
 *
 * Skills used: fetch-sec-filing.ts (EdgarProvider — EDGAR API, free, no key)
 *
 * Event types emitted (V1 taxonomy via publishEvent):
 *   GOING_CONCERN | SEC_OTHER
 *   (covenant_waiver and ceo_departure signals → SEC_OTHER with concern_category)
 *
 * Severity mapping:
 *   going_concern_warning / cash_runway_<3_quarters → critical
 *   covenant_waiver / CEO_departure                → high
 *   other                                          → medium
 *
 * Deduplication: accession_number per customer (sec_filings unique index).
 *   Skips filings already in sec_filings.
 *
 * Rate limit: 60 minutes between runs (HTTP 429 if exceeded).
 * Demo mode:  Returns a pre-baked run log. No rows written.
 *             Controlled by DEMO_MODE=true Supabase secret.
 * Max customers per run: 10 live (real sequential EDGAR HTTP calls), 200 in
 *   demo (indexed Postgres lookup only, no external calls) — see
 *   MAX_CUSTOMERS_PER_RUN_LIVE / MAX_CUSTOMERS_PER_RUN_DEMO. Ordered by
 *   last_checked_at ascending so coverage rotates fairly under the live cap.
 */
import { secSignalLabel } from "../_shared/sec_signal_labels.ts";
import { newInAmendment, originalOf, secSeverity, type KnownFiling } from "../_shared/sec_8k_items.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { fetchSecFilings, fetchSeedSecFilings } from "../_shared/skills/integration/fetch-sec-filing.ts";
import { deliverMessage, LogProvider } from "../_shared/skills/integration/deliver-message.ts";
import { publishEvent } from "../_shared/publishEvent.ts";
import { agentCallerProblem } from "../_shared/agent_gate.ts";
import { isDemoReplay } from "../_shared/demo/replay_auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const RATE_LIMIT_MINUTES = 60;
// Live: real, sequential EDGAR HTTP calls per customer (submissions + per-filing
// index/document fetches) — a genuine execution-time and courtesy-rate-limit
// concern against a third-party API, so kept conservative.
// Demo: fetchSeedSecFilings is a single indexed Postgres lookup against a 2-row
// seed table — zero external calls, so the cap is only a generous backstop, not
// a real constraint. Sized comfortably above the current 47 monitored customers
// so every one is genuinely reprocessed every run, not an arbitrary subset.
const MAX_CUSTOMERS_PER_RUN_LIVE = 10;
const MAX_CUSTOMERS_PER_RUN_DEMO = 200;
const CREDIT_TEAM_EMAIL = Deno.env.get("CREDIT_TEAM_EMAIL") ?? "credit-team@company.com";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const notAllowed = await agentCallerProblem(req);
  if (notAllowed) return notAllowed;

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  const { triggered_by } = await req.json().catch(() => ({ triggered_by: "manual" }));
  const agent_name = "sec_monitor_agent";
  const DEMO_MODE = Deno.env.get("DEMO_MODE") === "true";

  // --- Rate limit check ---
  const cutoff = new Date(Date.now() - RATE_LIMIT_MINUTES * 60 * 1000).toISOString();
  const { data: recentRuns } = await supabase
    .from("agent_runs")
    .select("id, started_at, status")
    .eq("agent_name", agent_name)
    .gte("started_at", cutoff)
    .in("status", ["completed", "running"])
    .limit(1);

  // The demo's own rebuild is not rate limited (it has just deleted the demo's events).
  if (recentRuns && recentRuns.length > 0 && !isDemoReplay(req)) {
    return new Response(JSON.stringify({
      error: "rate_limited",
      message: "This agent was run recently. Please wait before running again.",
      last_run_at: recentRuns[0].started_at,
    }), {
      status: 429,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const run_id = crypto.randomUUID();

  await supabase.from("agent_runs").insert({
    id: run_id,
    agent_name,
    status: "running",
    started_at: new Date().toISOString(),
    triggered_by,
  });

  // Demo repeatability: clear this agent's prior demo output so each demo run
  // regenerates from seed. Gated on DEMO_MODE — production never self-deletes.
  // Clears emitted events AND the pipeline-generated sec_filings rows (those with
  // an accession_number — emission is gated on a new accession insert, so without
  // clearing, re-runs dedup-skip and emit nothing). The accession-null rows are
  // preserved: they are not pipeline output (seed_sec_filings produces only 2
  // accession-bearing filings) and would not regenerate.
  if (DEMO_MODE) {
    const { error: evReset } = await supabase
      .from("credit_events").delete()
      .eq("source_agent", agent_name).eq("is_demo", true);
    if (evReset) console.error("[sec-monitor-agent] credit_events reset failed:", JSON.stringify(evReset));

    const { error: sfReset } = await supabase
      .from("sec_filings").delete()
      .eq("is_demo", true).not("accession_number", "is", null);
    if (sfReset) console.error("[sec-monitor-agent] sec_filings reset failed:", JSON.stringify(sfReset));
  }

  try {
    // 1. Load monitored customers (with customer join, is_demo filter, capped).
    //    Ordered by last_checked_at ascending (nulls first) so the customers
    //    that have gone longest without a check are processed first — a
    //    self-balancing rotation. This matters for the live cap (still real
    //    and below the customer count): a flat customer_id sort with a static
    //    limit would freeze on the same subset forever. It's a no-op for the
    //    demo cap, which is sized above the whole customer set anyway.
    const maxCustomersPerRun = DEMO_MODE ? MAX_CUSTOMERS_PER_RUN_DEMO : MAX_CUSTOMERS_PER_RUN_LIVE;
    const { data: monitoring, error: monitoringError } = await supabase
      .from("sec_monitoring")
      .select("id, customer_id, cik, risk_signals_detected, customers!inner(company_name)")
      .eq("is_demo", DEMO_MODE)
      .order("last_checked_at", { ascending: true, nullsFirst: true })
      .limit(maxCustomersPerRun);
    if (monitoringError) {
      console.error("sec_monitoring query failed:", JSON.stringify(monitoringError));
    }

    const scanned = monitoring?.length ?? 0;
    let conditionsFound = 0;
    let messagesComposed = 0;
    const now = new Date().toISOString();

    // 2. Process each monitored customer
    for (const row of (monitoring ?? [])) {
      const monitoringId = row.id as string;
      const customerId   = row.customer_id as string;
      const cik          = row.cik as string | null;
      const customer     = row.customers as any;
      const companyName  = customer.company_name;

      if (!cik) {
        console.warn(`No CIK for customer ${customerId} (${companyName}) — skipping`);
        await supabase.from("sec_monitoring")
          .update({ last_checked_at: now })
          .eq("id", monitoringId);
        continue;
      }

      try {
        const filings = DEMO_MODE
          ? await fetchSeedSecFilings({ cik, company_name: companyName, days_back: 90 })
          : await fetchSecFilings({ cik, company_name: companyName, days_back: 90 });

        const newRiskSignals: string[] = [];
        let hasNewAlerts = false;

        for (const filing of filings) {
          // Dedup: accession_number is globally unique in EDGAR
          const { data: existing, error: existingError } = await supabase
            .from("sec_filings")
            .select("id")
            .eq("accession_number", filing.accession_number)
            .limit(1);
          if (existingError) console.error("[sec-monitor-agent] sec_filings dedup check failed:", existingError.message);

          if (existing && existing.length > 0) continue;

          // Insert to sec_filings (ON CONFLICT DO NOTHING via unique index)
          const { error: insertError } = await supabase.from("sec_filings").insert({
            customer_id:      customerId,
            filing_type:      filing.filing_type,
            filing_date:      filing.filing_date,
            key_findings:     filing.key_findings,
            risk_signals:     filing.risk_signals,
            accession_number: filing.accession_number,
            form:             filing.form,
            items:            filing.items,
            event_date:       filing.event_date,
            document_url:     filing.document_url,
            cik:              filing.cik,
            provider:         filing.provider,
            agent_name,
            is_demo:          DEMO_MODE,
          });

          if (insertError) {
            console.error(`[sec-monitor-agent] sec_filings insert failed for ${companyName} ${filing.accession_number}:`, insertError.message);
            continue;
          }

          if (filing.risk_signals.length === 0) continue;

          // An amendment (8-K/A) usually corrects a filing already alerted on: only signals no
          // earlier filing of this customer raised make a new event, so one event never fires twice.
          // The original is the filing with the same company, the same event date on the cover page
          // (an amendment keeps it) and an item in common. The amendment updates that event: only
          // what it adds raises a new one. Filings stored before event dates were kept fall back to
          // the signals of the company's filings in the last 180 days.
          let updatesFiling: KnownFiling | null = null;
          if (filing.is_amendment) {
            const { data: earlier } = await supabase.from("sec_filings").select("accession_number, event_date, items, risk_signals, filing_date")
              .eq("customer_id", customerId).neq("accession_number", filing.accession_number)
              .gte("filing_date", new Date(Date.parse(filing.filing_date) - 365 * 86_400_000).toISOString().slice(0, 10));
            const known = (earlier ?? []) as KnownFiling[];
            updatesFiling = originalOf(filing, known);
            const compareWith = updatesFiling ? [updatesFiling]
              : filing.event_date ? []
              : known.filter((k) => Date.parse(k.filing_date) >= Date.parse(filing.filing_date) - 180 * 86_400_000);
            const fresh = newInAmendment(filing.risk_signals, compareWith.map((k) => k.risk_signals ?? []));
            if (fresh.length === 0) {
              console.log(`[sec-monitor-agent] ${companyName} ${filing.form} ${filing.accession_number}: updates ${updatesFiling?.accession_number ?? "an earlier filing"}, nothing new`);
              continue;
            }
            filing.risk_signals = fresh;
          }

          // New alert filing
          hasNewAlerts = true;
          conditionsFound++;
          newRiskSignals.push(...filing.risk_signals);

          // Map risk signals to V1 event type + severity.
          // Only GOING_CONCERN uses a typed event — its required fields are all
          // extractable from EDGAR data. Covenant and CEO signals map to SEC_OTHER
          // because we don't extract the structured fields those typed events require.
          const isGoingConcern = filing.risk_signals.includes("going_concern_warning") ||
            filing.risk_signals.includes("cash_runway_<3_quarters");

          // Bankruptcy, an accelerated debt and non-reliance are critical; layoffs, an impairment,
          // an auditor change, a covenant waiver or the CEO leaving are high (_shared/sec_8k_items.ts).
          const severity = secSeverity(filing.risk_signals);

          const severityScore = severity === "critical" ? 92 : severity === "high" ? 75 : 52;

          // Normalise filing type to V1 FilingSourceTypeEnum
          const filingSourceType = (["10-K", "10-Q", "8-K"] as const).includes(
            filing.filing_type as "10-K" | "10-Q" | "8-K"
          ) ? filing.filing_type as "10-K" | "10-Q" | "8-K" : "other" as const;

          // Evidence URL is required for all SEC event payloads — skip if missing
          if (!filing.document_url) {
            console.warn(`No document_url for ${companyName} ${filing.accession_number} — skipping credit event`);
          } else if (isGoingConcern) {
            const title = `${companyName}: Going-concern doubt flagged in ${filing.filing_type} filing`;
            const summaryText = `${title}. Warning signs: ${filing.risk_signals.map(secSignalLabel).join(", ")}.`;
            await publishEvent({
              event_type:   "GOING_CONCERN",
              severity,
              scope:        "customer",
              customer_id:  customerId,
              source_agent: agent_name,
              run_id,
              title,
              description:  `Warning signs in its ${filing.filing_type} filed ${filing.filing_date}: ${filing.risk_signals.map(secSignalLabel).join(", ")}`,
              summary:      summaryText,
              payload: {
                severity_score:     severityScore,
                filing_source_type: filingSourceType,
                evidence_url:       filing.document_url,
                summary:            summaryText,
              },
              is_demo: DEMO_MODE,
            });
          } else {
            const ITEM_TITLE: Record<string, string> = {
              bankruptcy_filing: "Bankruptcy or receivership reported",
              debt_acceleration: "Debt obligation accelerated",
              non_reliance_restatement: "Earlier financials no longer to be relied on",
              exit_costs_layoffs: "Exit costs or layoffs reported",
              material_impairment: "Material impairment reported",
              auditor_change: "Auditor change reported",
              delisting_notice: "Delisting notice received",
              late_filing: "Late filing notice",
              cybersecurity_incident: "Material cybersecurity incident reported",
              material_agreement_terminated: "Material agreement terminated",
              officer_change: "Director or officer change reported",
            };
            const itemSignal = ["bankruptcy_filing", "debt_acceleration", "non_reliance_restatement", "delisting_notice", "late_filing", "exit_costs_layoffs", "material_impairment", "auditor_change", "cybersecurity_incident", "material_agreement_terminated", "officer_change"]
              .find((x) => filing.risk_signals.includes(x));
            const concernCategory = itemSignal ? itemSignal
              : filing.risk_signals.includes("covenant_waiver") ? "covenant_waiver"
              : filing.risk_signals.includes("CEO_departure") ? "ceo_departure"
              : "other";
            const form = filing.form || filing.filing_type;
            const update = updatesFiling ? ` (update to its ${updatesFiling.filing_date} filing)` : "";
            const title = itemSignal
              ? `${companyName}: ${ITEM_TITLE[itemSignal]} in ${form} filing${update}`
              : concernCategory === "covenant_waiver"
              ? `${companyName}: Covenant waiver disclosed in ${form} filing`
              : concernCategory === "ceo_departure"
              ? `${companyName}: CEO departure disclosed in ${form} filing`
              : `${companyName}: Notable item flagged in ${form} filing`;
            const summaryText = `${title}. Warning signs: ${filing.risk_signals.map(secSignalLabel).join(", ")}.`;
            await publishEvent({
              event_type:   "SEC_OTHER",
              severity,
              scope:        "customer",
              customer_id:  customerId,
              source_agent: agent_name,
              run_id,
              title,
              description:  `Warning signs in its ${filing.filing_type} filed ${filing.filing_date}: ${filing.risk_signals.map(secSignalLabel).join(", ")}`,
              summary:      summaryText,
              payload: {
                severity_score:     severityScore,
                filing_source_type: filingSourceType,
                concern_category:   concernCategory,
                evidence_url:       filing.document_url,
                summary:            summaryText,
              },
              is_demo: DEMO_MODE,
            });
          }

          // Compose email alert
          const alertSubject = `SEC Alert: ${companyName} (${cik}) — ${filing.risk_signals.length} risk signal(s) in ${filing.filing_type}`;
          const alertBody = [
            `SEC Filing Alert`,
            `Company: ${companyName}`,
            `CIK: ${cik}`,
            `Filing Type: ${filing.filing_type}`,
            `Filing Date: ${filing.filing_date}`,
            ``,
            `Warning signs: ${filing.risk_signals.map(secSignalLabel).join(", ")}`,
            ``,
            `Key Findings: ${filing.key_findings || "(text not extracted)"}`,
            ``,
            `Filing URL: ${filing.document_url}`,
            ``,
            `Please review the filing and assess impact on credit exposure.`,
          ].join("\n");

          const { error: msgError } = await supabase.from("agent_messages").insert({
            run_id,
            agent_name,
            customer_id:     customerId,
            channel:         "email",
            template_type:   "sec_alert",
            recipient_type:  "credit_committee",
            recipient_name:  "Credit Analysis Team",
            recipient_email: CREDIT_TEAM_EMAIL,
            subject:         alertSubject,
            body:            alertBody,
            status:          "draft",
            is_demo:         DEMO_MODE,
          });
          if (!msgError) messagesComposed++;

          // Attempt delivery (LogProvider fallback always succeeds)
          await deliverMessage(
            { channel: "email", recipient: CREDIT_TEAM_EMAIL, subject: alertSubject, body: alertBody },
            [new LogProvider()]
          );
        }

        // Update sec_monitoring with latest alert state + last_checked_at
        const updatePayload: Record<string, unknown> = { last_checked_at: now };
        if (hasNewAlerts) {
          updatePayload.alert_triggered = true;
          updatePayload.alert_date      = now.slice(0, 10);
          updatePayload.risk_signals_detected = [...new Set(newRiskSignals)];
        } else {
          // No qualifying risk signal found this run — actively clear any
          // previously-set alert state rather than leaving it stale. Without
          // this, a customer whose condition resolved (or whose evidence was
          // reset and is being freshly re-evaluated) would show a permanently
          // frozen "Alert Active" with no backing credit_events/sec_filings.
          updatePayload.alert_triggered = false;
          updatePayload.alert_date      = null;
          updatePayload.risk_signals_detected = [];
        }
        await supabase.from("sec_monitoring")
          .update(updatePayload)
          .eq("id", monitoringId);

      } catch (err) {
        console.error(`Failed to process ${companyName} (CIK: ${cik}):`, (err as Error).message);
        // Non-fatal — continue with next customer
        await supabase.from("sec_monitoring")
          .update({ last_checked_at: now })
          .eq("id", monitoringId);
      }
    }

    await supabase.from("agent_runs").update({
      status:            "completed",
      completed_at:      now,
      customers_scanned: scanned,
      conditions_found:  conditionsFound,
      messages_composed: messagesComposed,
      actions_taken:     0,
      summary: `Scanned ${scanned} customers via EDGAR. Found ${conditionsFound} new risk signals. Composed ${messagesComposed} alerts.`,
    }).eq("id", run_id);

    return new Response(JSON.stringify({ run_id, status: "completed" }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  } catch (err) {
    await supabase.from("agent_runs").update({
      status:       "failed",
      completed_at: new Date().toISOString(),
      summary:      `Error: ${(err as Error).message}`,
    }).eq("id", run_id);

    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
