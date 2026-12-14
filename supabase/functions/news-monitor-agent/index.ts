/**
 * News Monitor Agent — supabase/functions/news-monitor-agent/index.ts
 *
 * Full live news pipeline: searches for negative news about each customer via
 * Tavily and Trade Credit Monitor (insolvency notices and trade-credit stories that
 * name the customer; TCM_API_URL, on by default), classifies articles with Claude Haiku (falling back to keywords),
 * deduplicates by content fingerprint, writes credit events, and composes
 * Microsoft Teams alerts for medium/high/critical findings.
 *
 * If TAVILY_API_KEY is absent the agent falls back to processing existing
 * unreviewed rows in negative_news (original behaviour — preserves demo
 * compatibility without a search subscription).
 *
 * Request body: { triggered_by?: string }
 * Response:     { run_id: string, status: "completed" }
 *
 * Tables read:  customers, negative_news
 * Tables written: negative_news, credit_events, agent_messages, agent_runs
 *
 * Event types emitted:
 *   NEWS_EVENT (sentiment + subcategory in payload)
 *
 * Rate limit: 60 minutes between runs (HTTP 429 if exceeded).
 * Demo mode:  Reads seed articles from seed_news via searchSeedNews and runs
 *             the full pipeline (classify -> publishEvent), identical to
 *             production. Controlled by DEMO_MODE=true Supabase secret.
 */

import { llmAvailable } from "../_shared/llm.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { composeTeamsAlert } from "../_shared/skills/generative/compose-teams-alert.ts";
import { classifyNews } from "../_shared/skills/generative/classify-news.ts";
import {
  generateFingerprint,
  searchNews,
  searchSeedNews,
  TavilyProvider,
} from "../_shared/skills/integration/search-news.ts";
import { TradeCreditMonitorProvider, tcmBase } from "../_shared/skills/integration/trade-credit-monitor.ts";
import { publishEvent } from "../_shared/publishEvent.ts";
import { severityToScore } from "../_shared/event_schemas.ts";
import { agentCallerProblem } from "../_shared/agent_gate.ts";
import { isDemoReplay } from "../_shared/demo/replay_auth.ts";

// ─── Constants ────────────────────────────────────────────────────────────────

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const RATE_LIMIT_MINUTES = 60;
const CONFIDENCE_THRESHOLD = 0.7;
/** Without an AI model: keyword matches for critical and high news (scored 0.6) are kept. */
const KEYWORD_ONLY_THRESHOLD = 0.6;
const MAX_CUSTOMERS = 10;

// ─── Handler ──────────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const notAllowed = await agentCallerProblem(req);
  if (notAllowed) return notAllowed;

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  const { triggered_by } = await req.json().catch(() => ({ triggered_by: "manual" }));
  const agent_name = "news_monitor_agent";
  const DEMO_MODE = Deno.env.get("DEMO_MODE") === "true";

  // ── Rate limit check ────────────────────────────────────────────────────────

  const cutoff = new Date(Date.now() - RATE_LIMIT_MINUTES * 60 * 1000).toISOString();
  const { data: recentRuns, error: recentRunsError } = await supabase
    .from("agent_runs")
    .select("id, started_at, status")
    .eq("agent_name", agent_name)
    .gte("started_at", cutoff)
    .in("status", ["completed", "running"])
    .limit(1);
  if (recentRunsError) console.error("[news-monitor-agent] agent_runs query failed:", recentRunsError.message);

  // The demo's own rebuild is not rate limited (it has just deleted the demo's events).
  if (recentRuns && recentRuns.length > 0 && !isDemoReplay(req)) {
    return new Response(
      JSON.stringify({
        error: "rate_limited",
        message: "This agent was run recently. Please wait before running again.",
        last_run_at: recentRuns[0].started_at,
      }),
      { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  // ── Create run record ───────────────────────────────────────────────────────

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
  // Clears both emitted events AND the pipeline-generated negative_news rows
  // (emission is gated on a successful negative_news insert, which dedups on
  // content_fingerprint — without clearing, re-runs skip and emit nothing).
  if (DEMO_MODE) {
    const { error: evReset } = await supabase
      .from("credit_events").delete()
      .eq("source_agent", agent_name).eq("is_demo", true);
    if (evReset) console.error("[news-monitor-agent] credit_events reset failed:", JSON.stringify(evReset));

    const { error: nnReset } = await supabase
      .from("negative_news").delete()
      .eq("is_demo", true);
    if (nnReset) console.error("[news-monitor-agent] negative_news reset failed:", JSON.stringify(nnReset));
  }

  try {
    const tavilyKey = Deno.env.get("TAVILY_API_KEY");
    const anthropicKey = Deno.env.get("ANTHROPIC_API_KEY");

    // Live sources: Tavily (TAVILY_API_KEY) and Trade Credit Monitor (TCM_API_URL; on by
    // default: insolvency notices and trade-credit stories that name the customer).
    const tcm = tcmBase((k) => Deno.env.get(k));
    const liveProviders = [
      ...(tavilyKey ? [new TavilyProvider(tavilyKey)] : []),
      ...(tcm ? [new TradeCreditMonitorProvider(tcm)] : []),
    ];

    // ── Backward-compat: no live source → process existing unreviewed rows ─────

    if (!liveProviders.length && !DEMO_MODE) {
      console.log("[news-monitor-agent] No TAVILY_API_KEY and Trade Credit Monitor off — falling back to existing unreviewed rows");
      return await legacyPath(supabase, run_id, agent_name, corsHeaders);
    }

    // ── Live pipeline ─────────────────────────────────────────────────────────

    // In demo, process exactly the customers that have seed_news rows (mirrors
    // the SEC agent driving off its demo monitoring rows). Production keeps the
    // existing behaviour: the first MAX_CUSTOMERS customers.
    let customerQuery = supabase
      .from("customers")
      .select("id, company_name")
      .eq("lifecycle_status", "active");

    if (DEMO_MODE) {
      const { data: seedCustomers, error: seedCustError } = await supabase
        .from("seed_news")
        .select("customer_id");
      if (seedCustError) throw seedCustError;
      const seedIds = [...new Set((seedCustomers ?? []).map((r) => r.customer_id))];
      customerQuery = customerQuery.in("id", seedIds);
    } else {
      customerQuery = customerQuery.limit(MAX_CUSTOMERS);
    }

    const { data: customers, error: custError } = await customerQuery;

    if (custError) throw custError;

    let customersScanned = 0;
    let conditionsFound = 0;
    let messagesComposed = 0;

    for (const customer of (customers ?? [])) {
      customersScanned++;
      console.log(`[news-monitor-agent] Customer: ${customer.company_name} (${customer.id})`);

      const articles = DEMO_MODE
        ? await searchSeedNews({ customer_id: customer.id })
        : await searchNews({
            company_name: customer.company_name,
            days_back: 7,
            max_results: 10,
            providers: liveProviders,
          });

      console.log(`[news-monitor-agent]   ${articles.length} articles found`);

      for (const article of articles) {
        // Demo seed news is written for today by the demo rebuild (_shared/demo/rebuild.ts), so
        // its dates are used as they are, like live news.
        const articleDate = article.published_date
          ? article.published_date.slice(0, 10)
          : new Date().toISOString().slice(0, 10);

        const fingerprint = generateFingerprint(customer.id, article.headline, articleDate);

        // Skip if already in the database
        const { data: existing } = await supabase
          .from("negative_news")
          .select("id")
          .eq("content_fingerprint", fingerprint)
          .maybeSingle();

        if (existing) {
          console.log(`[news-monitor-agent]   Duplicate — skipping: ${article.headline.slice(0, 60)}`);
          continue;
        }

        // Classify
        const classification = await classifyNews({
          headline: article.headline,
          summary: article.summary,
          source: article.source,
          company_name: customer.company_name,
          // The demo's articles are fictional and written to be relevant: classified by keywords,
          // with no AI call (2026-11-24: the 04:00 rebuild ran while the API credit was used up, the
          // AI classification failed, the keyword fallback scored 0.6 < 0.7 and the demo had no news).
          anthropic_api_key: DEMO_MODE ? undefined : anthropicKey,
          use_model: !DEMO_MODE && llmAvailable(),
          confidence_threshold: CONFIDENCE_THRESHOLD,
        });
        if (DEMO_MODE && classification.classified_by !== "claude") {
          classification.confidence = Math.max(classification.confidence, Number(article.relevance_score ?? 0));
        }

        console.log(
          `[news-monitor-agent]   severity=${classification.severity}` +
          ` confidence=${classification.confidence}` +
          ` by=${classification.classified_by}`
        );

        // No AI model set up: news is sorted by keywords only. A critical or high keyword match
        // (confidence 0.6) is kept, so an install without a model still gets news alerts; weaker
        // matches are skipped. Settings › Connectors and the News page say a model is missing.
        const threshold = !DEMO_MODE && !llmAvailable() && classification.classified_by === "keyword"
          ? KEYWORD_ONLY_THRESHOLD : CONFIDENCE_THRESHOLD;
        if (classification.confidence < threshold) {
          console.log(`[news-monitor-agent]   Low confidence — skipping`);
          continue;
        }

        // Insert to negative_news. Duplicates are already filtered by the
        // explicit content_fingerprint dedup check earlier in this loop, so a
        // plain insert is correct here. (An upsert with ON CONFLICT cannot match
        // the partial unique index on content_fingerprint anyway.)
        const { data: newsRow, error: newsError } = await supabase.from("negative_news").insert({
          customer_id: customer.id,
          headline: article.headline,
          summary: article.summary,
          source: article.source,
          url: article.url,
          news_date: articleDate,
          relevance_score: article.relevance_score,
          severity: classification.severity,
          category: classification.category,
          sentiment_score: classification.sentiment_score,
          reviewed: false,
          is_demo: DEMO_MODE,
          content_fingerprint: fingerprint,
          classification_source: classification.classified_by,
          confidence: classification.confidence,
          provider: article.provider,
        }).select("id").single();

        if (newsError) {
          console.log(`[news-monitor-agent]   negative_news insert error: ${newsError.message}`);
          continue;
        }

        conditionsFound++;

        // Low severity: no credit event or alert
        if (classification.severity === "low") {
          continue;
        }

        // Medium / high / critical: emit NEWS_EVENT via publishEvent
        try {
          await publishEvent({
            event_type:   "NEWS_EVENT",
            severity:     classification.severity,
            scope:        "customer",
            customer_id:  customer.id,
            source_agent: agent_name,
            run_id,
            negative_news_id: newsRow?.id ?? null,
            title:        `${customer.company_name}: ${article.headline}`,
            description:  article.summary,
            summary:      article.summary,
            payload: {
              severity_score:  severityToScore(classification.severity),
              sentiment:       "negative",
              sentiment_score: classification.sentiment_score,
              subcategory:     classification.category,
              article_title:   article.headline,
              article_url:     article.url,
              published_at:    `${articleDate}T00:00:00Z`,
              source:          article.source,
              provider:        article.provider,
              key_phrases:     [],
              summary:         article.summary,
            },
            is_demo: DEMO_MODE,
          });
        } catch (err) {
          console.log(`[news-monitor-agent]   publishEvent failed for ${customer.company_name}: ${(err as Error).message}`);
          continue;
        }

        // Teams alert
        const alert = composeTeamsAlert({
          alert_type: "news_alert",
          company_name: customer.company_name,
          severity: classification.severity,
          headline: article.headline,
          details: [
            `Source: ${article.source} | Date: ${articleDate} | Category: ${classification.category}`,
            `Sentiment score: ${classification.sentiment_score}`,
            article.summary ? `\n${article.summary}` : "",
          ].join("\n"),
          recommended_action: `Review and assess credit impact for ${customer.company_name}.`,
        });

        const { error: msgError } = await supabase.from("agent_messages").insert({
          run_id,
          agent_name,
          customer_id: customer.id,
          channel: "teams",
          template_type: "news_alert",
          recipient_type: "credit_committee",
          recipient_name: "Credit Risk Team",
          subject: alert.subject,
          body: alert.body,
          status: "draft",
          is_demo: DEMO_MODE,
        });

        if (!msgError) messagesComposed++;
      }
    }

    await supabase
      .from("agent_runs")
      .update({
        status: "completed",
        completed_at: new Date().toISOString(),
        customers_scanned: customersScanned,
        conditions_found: conditionsFound,
        messages_composed: messagesComposed,
        actions_taken: 0,
        summary:
          `Searched news for ${customersScanned} customers. ` +
          `Inserted ${conditionsFound} relevant articles. ` +
          `Composed ${messagesComposed} alerts.`,
      })
      .eq("id", run_id);

    return new Response(
      JSON.stringify({ run_id, status: "completed" }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    await supabase
      .from("agent_runs")
      .update({
        status: "failed",
        completed_at: new Date().toISOString(),
        summary: `Error: ${(err as Error).message}`,
      })
      .eq("id", run_id);

    return new Response(
      JSON.stringify({ error: (err as Error).message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});

// ─── Legacy fallback (no Tavily key) ─────────────────────────────────────────
//
// Preserves original behaviour: reads unreviewed negative_news rows, processes
// the top 5 critical/high items, writes credit events and agent_messages.

async function legacyPath(
  supabase: any,
  run_id: string,
  agent_name: string,
  headers: Record<string, string>
): Promise<Response> {
  const { data: news, error: newsError } = await supabase
    .from("negative_news")
    .select("*, customers(company_name)")
    .eq("reviewed", false)
    .order("news_date", { ascending: false });
  if (newsError) console.error("[news-monitor-agent] legacyPath negative_news query failed:", newsError.message);

  const scanned = news?.length ?? 0;
  const critical = (news ?? []).filter(
    (n: any) => n.severity === "critical" || n.severity === "high"
  );
  let messagesComposed = 0;

  for (const item of critical.slice(0, 5)) {
    const cust = (item as any).customers;

    const alert = composeTeamsAlert({
      alert_type: "news_alert",
      company_name: cust?.company_name ?? "Unknown",
      severity: item.severity as "critical" | "high" | "medium" | "low",
      headline: item.headline,
      details: `Source: ${item.source} | Date: ${item.news_date} | Category: ${item.category}\nSentiment score: ${item.sentiment_score}\n\n${item.summary ?? ""}`,
      recommended_action: `Review and assess credit impact for ${cust?.company_name}.`,
    });

    const { error: msgError } = await supabase.from("agent_messages").insert({
      run_id,
      agent_name,
      customer_id: item.customer_id,
      channel: "teams",
      template_type: "news_alert",
      recipient_type: "credit_committee",
      recipient_name: "Credit Risk Team",
      subject: alert.subject,
      body: alert.body,
      status: "draft",
      is_demo: false,
    });
    if (!msgError) messagesComposed++;

    try {
      await publishEvent({
        event_type:   "NEWS_EVENT",
        severity:     item.severity as "critical" | "high" | "medium" | "low" | "info",
        scope:        "customer",
        customer_id:  item.customer_id,
        source_agent: agent_name,
        run_id,
        negative_news_id: item.id,
        title:        `${cust?.company_name ?? "Unknown"}: ${item.headline}`,
        description:  item.summary ?? "",
        summary:      item.summary ?? `${cust?.company_name ?? "Unknown"}: ${item.headline}`,
        payload: {
          severity_score:  severityToScore(item.severity as "critical" | "high" | "medium" | "low" | "info"),
          sentiment:       "negative",
          // -0.5 fallback for the rare legacy row lacking a stored sentiment_score
          // (legacyPath only processes critical/high negative items, so a moderate-negative default is reasonable)
          sentiment_score: item.sentiment_score != null ? Number(item.sentiment_score) : -0.5,
          subcategory:     item.category ?? "other",
          article_title:   item.headline,
          article_url:     item.url ?? null,
          published_at:    item.news_date ? `${String(item.news_date).slice(0, 10)}T00:00:00Z` : new Date().toISOString(),
          source:          item.source ?? "unknown",
          provider:        item.provider ?? "manual",
          key_phrases:     [],
          summary:         item.summary ?? `${cust?.company_name ?? "Unknown"}: ${item.headline}`,
        },
        is_demo: false,
      });
    } catch (err) {
      console.log(`[news-monitor-agent]   legacyPath publishEvent failed for ${cust?.company_name ?? "Unknown"}: ${(err as Error).message}`);
    }
  }

  await supabase
    .from("agent_runs")
    .update({
      status: "completed",
      completed_at: new Date().toISOString(),
      customers_scanned: scanned,
      conditions_found: critical.length,
      messages_composed: messagesComposed,
      actions_taken: 0,
      summary: `Legacy mode: scanned ${scanned} unreviewed items. Found ${critical.length} critical/high. Composed ${messagesComposed} notifications.`,
    })
    .eq("id", run_id);

  return new Response(
    JSON.stringify({ run_id, status: "completed", mode: "legacy" }),
    { headers: { ...headers, "Content-Type": "application/json" } }
  );
}


