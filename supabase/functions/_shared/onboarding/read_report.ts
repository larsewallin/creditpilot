/**
 * Reads the score off a credit provider's report (PDF or image) the credit team attached, so
 * nobody types it by hand. The model only transcribes: it returns the score exactly as printed
 * and the line it read it from. Code then checks the answer: a known provider, a score that the
 * provider's own scale accepts (score_providers.ts), a quote that contains it, a date that
 * parses. Anything that fails is left for the person to type. The person always sees the quote
 * and the page and keeps or corrects the values before the application is saved.
 *
 * Needs Anthropic: reading a PDF or image needs a model that takes documents; with your own
 * model (an OpenAI-compatible server) the score is typed as before.
 */
import { PROVIDER } from "./score_providers.ts";

export const READ_REPORT_MODEL = "claude-sonnet-5";

export type ReportFileType = "pdf" | "png" | "jpg";

export interface ReadReportResult {
  provider: string | null;
  raw: string | null;
  as_of: string | null;
  max_credit_usd: number | null;
  quote: string | null;
  page: number | null;
  /** Plain-language reasons a value was left blank. */
  notes: string[];
}

const SYSTEM = `You transcribe a business credit report. Answer with one JSON object and nothing else:
{"provider": one of PROVIDER_IDS or null,
 "raw": the company's main credit score or rating exactly as printed (digits or letters only, e.g. "72", "B", "3"), or null,
 "as_of": the report's date as YYYY-MM-DD, or null,
 "max_credit_usd": the provider's recommended maximum credit in US dollars as a number, or null if none or not in USD,
 "quote": the exact line of the report the score is printed on, copied character for character, or null,
 "page": the page number the score is on, or null}
Copy, never calculate or convert. If you are not sure, use null.`;

export function readReportRequest(type: ReportFileType, base64: string, providerIds: string[]) {
  const media = type === "pdf" ? "application/pdf" : type === "png" ? "image/png" : "image/jpeg";
  const block = type === "pdf"
    ? { type: "document", source: { type: "base64", media_type: media, data: base64 } }
    : { type: "image", source: { type: "base64", media_type: media, data: base64 } };
  return {
    model: READ_REPORT_MODEL,
    max_tokens: 400,
    temperature: 0,
    system: SYSTEM.replace("PROVIDER_IDS", providerIds.map((p) => `"${p}"`).join(", ")),
    messages: [{ role: "user", content: [block, { type: "text", text: "Transcribe the credit score from this report." }] }],
  };
}

/** Checks the model's answer; keeps only what passes. */
export function checkReportAnswer(text: string, providerIds: string[]): ReadReportResult {
  const out: ReadReportResult = { provider: null, raw: null, as_of: null, max_credit_usd: null, quote: null, page: null, notes: [] };
  const m = text.match(/\{[\s\S]*\}/);
  let a: Record<string, unknown>;
  try { a = m ? JSON.parse(m[0]) : {}; } catch { out.notes.push("The report could not be read; type the score."); return out; }

  const provider = typeof a.provider === "string" && providerIds.includes(a.provider) ? a.provider : null;
  if (!provider) out.notes.push("The provider was not recognised; pick it.");
  out.provider = provider;

  const raw = typeof a.raw === "string" || typeof a.raw === "number" ? String(a.raw).trim() : "";
  const quote = typeof a.quote === "string" ? a.quote.trim() : "";
  const inQuote = !!raw && new RegExp(`(^|[^0-9A-Za-z])${raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^0-9A-Za-z]|$)`, "i").test(quote);
  const fitsScale = !!raw && (!provider || PROVIDER[provider]?.normalize(raw) != null);
  if (raw && inQuote && fitsScale) {
    out.raw = raw;
    out.quote = quote.slice(0, 300);
  } else if (raw) {
    out.notes.push(!inQuote ? "The score was not found on the line quoted from the report; type it." : "The score does not fit this provider's scale; type it.");
  } else {
    out.notes.push("No score was found in the report; type it.");
  }

  if (typeof a.as_of === "string" && /^\d{4}-\d{2}-\d{2}$/.test(a.as_of) && !Number.isNaN(Date.parse(a.as_of))) out.as_of = a.as_of;
  const mc = Number(a.max_credit_usd);
  if (a.max_credit_usd != null && Number.isFinite(mc) && mc > 0) out.max_credit_usd = Math.round(mc);
  const page = Number(a.page);
  if (Number.isInteger(page) && page > 0 && page < 1000) out.page = page;
  return out;
}
