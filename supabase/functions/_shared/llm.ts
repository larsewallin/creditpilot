/**
 * Which model answers, and where it runs. One place for every AI call in CreditPilot.
 *
 *   LLM_PROVIDER = anthropic (default)  Claude through the Anthropic API (ANTHROPIC_API_KEY)
 *   LLM_PROVIDER = openai-compatible    any server that speaks the OpenAI Chat Completions API:
 *                                       Ollama, vLLM, LM Studio, llama.cpp, LiteLLM, a cloud gateway…
 *     LLM_BASE_URL   e.g. http://host.docker.internal:11434/v1 (Ollama), http://my-vllm:8000/v1
 *     LLM_MODEL      the model for answers, e.g. qwen2.5:14b, llama3.1:8b, gpt-oss:20b
 *     LLM_SMALL_MODEL optional, for the small calls (picking data, follow-up questions); default LLM_MODEL
 *     LLM_API_KEY    optional, sent as a Bearer token when the server needs one
 *
 * With a model the company runs itself, nothing CreditPilot sends to a model leaves its network.
 * Claude's web search is an Anthropic tool, so web research is off with any other provider.
 */
import type { StreamHandlers, StreamResult } from "./claude_stream.ts";

export type Provider = "anthropic" | "openai-compatible";
export interface LlmConfig { provider: Provider; baseUrl: string; apiKey: string; model: string; smallModel: string }

type Env = (k: string) => string | undefined;
const denoEnv: Env = (k) => (globalThis as any).Deno?.env?.get(k);

export function llmConfig(env: Env = denoEnv): LlmConfig {
  const p = (env("LLM_PROVIDER") ?? "anthropic").trim().toLowerCase();
  const provider: Provider = p === "openai-compatible" || p === "openai" || p === "local" ? "openai-compatible" : "anthropic";
  const model = (env("LLM_MODEL") ?? "").trim();
  return {
    provider,
    baseUrl: (env("LLM_BASE_URL") ?? (provider === "anthropic" ? "https://api.anthropic.com" : "http://localhost:11434/v1")).replace(/\/+$/, ""),
    apiKey: provider === "anthropic" ? (env("ANTHROPIC_API_KEY") ?? "") : (env("LLM_API_KEY") ?? ""),
    model,
    smallModel: (env("LLM_SMALL_MODEL") ?? "").trim() || model,
  };
}

/** True when some model is configured to answer (an Anthropic key, or a model on another server). */
export const llmAvailable = (c: LlmConfig = llmConfig()) => c.provider === "anthropic" ? !!c.apiKey : !!c.model;

/** Web research uses Claude's own search tool, so it runs only with Anthropic. */
export const webSearchAvailable = (c: LlmConfig = llmConfig()) => c.provider === "anthropic";

/** The model to call: Claude model names in the code map to LLM_MODEL / LLM_SMALL_MODEL elsewhere. */
export function modelFor(requested: string, c: LlmConfig = llmConfig()): string {
  if (c.provider === "anthropic") return requested;
  return /haiku/i.test(requested) ? c.smallModel : c.model;
}

type Msg = { role: string; content: unknown };
export interface CompleteParams { model: string; max_tokens: number; system?: string; messages: Msg[]; temperature?: number }
export interface Completion { content: { type: "text"; text: string }[]; usage: { input_tokens: number; output_tokens: number }; stop_reason: string | null }

/** Anthropic content (string, or text blocks) as plain text for the Chat Completions format. */
const plain = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => (typeof b === "string" ? b : b?.text ?? "")).join("") : String(c ?? "");

export function toChatRequest(p: CompleteParams, c: LlmConfig, stream = false) {
  return {
    model: modelFor(p.model, c),
    max_tokens: p.max_tokens,
    ...(p.temperature !== undefined ? { temperature: p.temperature } : {}),
    messages: [...(p.system ? [{ role: "system", content: p.system }] : []), ...p.messages.map((m) => ({ role: m.role, content: plain(m.content) }))],
    ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
  };
}

const headers = (c: LlmConfig) => ({ "content-type": "application/json", ...(c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {}) });

/** One call to an OpenAI-compatible server, answered in the shape the Anthropic SDK returns. */
export async function completeOpenAI(p: CompleteParams, c: LlmConfig = llmConfig(), fetchFn: typeof fetch = fetch): Promise<Completion> {
  const res = await fetchFn(`${c.baseUrl}/chat/completions`, { method: "POST", headers: headers(c), body: JSON.stringify(toChatRequest(p, c)) });
  if (!res.ok) throw new Error(`Model server ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
  const d: any = await res.json();
  const choice = d.choices?.[0] ?? {};
  return {
    content: [{ type: "text", text: String(choice.message?.content ?? "") }],
    usage: { input_tokens: d.usage?.prompt_tokens ?? 0, output_tokens: d.usage?.completion_tokens ?? 0 },
    stop_reason: choice.finish_reason === "length" ? "max_tokens" : choice.finish_reason ? "end_turn" : null,
  };
}

/** The streamed answer from an OpenAI-compatible server, in streamClaude's shape (no web search). */
export async function streamOpenAI(
  body: { model: string; max_tokens: number; system: string; messages: unknown[] },
  h: StreamHandlers = {}, c: LlmConfig = llmConfig(), fetchFn: typeof fetch = fetch,
): Promise<StreamResult> {
  const res = await fetchFn(`${c.baseUrl}/chat/completions`, {
    method: "POST", headers: headers(c), body: JSON.stringify(toChatRequest(body as CompleteParams, c, true)),
  });
  if (!res.ok || !res.body) throw new Error(`Model server ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
  const out: StreamResult = { text: "", stop_reason: null, web: [], searches: [], usage: { input_tokens: 0, output_tokens: 0, web_searches: 0 } };
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let cut: number;
    while ((cut = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, cut).trim();
      buf = buf.slice(cut + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") continue;
      let ev: any;
      try { ev = JSON.parse(data); } catch { continue; }
      const ch = ev.choices?.[0];
      const t = ch?.delta?.content;
      if (typeof t === "string" && t) { out.text += t; h.onText?.(t); }
      if (ch?.finish_reason) out.stop_reason = ch.finish_reason === "length" ? "max_tokens" : "end_turn";
      if (ev.usage) { out.usage.input_tokens = ev.usage.prompt_tokens ?? 0; out.usage.output_tokens = ev.usage.completion_tokens ?? 0; }
    }
  }
  return out;
}

/**
 * One non-streamed call to whichever model is configured. With Anthropic, `apiKey` overrides
 * ANTHROPIC_API_KEY (the skills receive the key from their caller).
 */
export async function complete(p: CompleteParams, apiKey?: string, c: LlmConfig = llmConfig(), fetchFn: typeof fetch = fetch): Promise<Completion> {
  if (c.provider !== "anthropic") return completeOpenAI(p, c, fetchFn);
  const res = await fetchFn("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": apiKey || c.apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: p.model, max_tokens: p.max_tokens, ...(p.system ? { system: p.system } : {}), messages: p.messages, ...(p.temperature !== undefined ? { temperature: p.temperature } : {}) }),
  });
  if (!res.ok) throw new Error(`Anthropic ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
  const d: any = await res.json();
  return {
    content: [{ type: "text", text: (d.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("") }],
    usage: { input_tokens: d.usage?.input_tokens ?? 0, output_tokens: d.usage?.output_tokens ?? 0 },
    stop_reason: d.stop_reason ?? null,
  };
}
