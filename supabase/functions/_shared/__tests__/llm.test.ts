import { describe, expect, it } from "vitest";
import { completeOpenAI, llmAvailable, llmConfig, modelFor, streamOpenAI, toChatRequest, webSearchAvailable } from "../llm";

const env = (o: Record<string, string>) => (k: string) => o[k];
const local = llmConfig(env({ LLM_PROVIDER: "openai-compatible", LLM_BASE_URL: "http://ollama:11434/v1/", LLM_MODEL: "qwen2.5:14b", LLM_SMALL_MODEL: "qwen2.5:3b" }));

describe("llmConfig", () => {
  it("defaults to Anthropic, with web search", () => {
    const c = llmConfig(env({ ANTHROPIC_API_KEY: "k" }));
    expect(c.provider).toBe("anthropic");
    expect(llmAvailable(c)).toBe(true);
    expect(webSearchAvailable(c)).toBe(true);
    expect(modelFor("claude-haiku-4-5", c)).toBe("claude-haiku-4-5");
  });
  it("a model the company runs itself: its base URL and models, no web search", () => {
    expect(local.provider).toBe("openai-compatible");
    expect(local.baseUrl).toBe("http://ollama:11434/v1");
    expect(webSearchAvailable(local)).toBe(false);
    expect(modelFor("claude-sonnet-5", local)).toBe("qwen2.5:14b");
    expect(modelFor("claude-haiku-4-5-20251001", local)).toBe("qwen2.5:3b");
    expect(llmAvailable(llmConfig(env({ LLM_PROVIDER: "openai-compatible" })))).toBe(false);
  });
  it("small model falls back to the main model", () => {
    const c = llmConfig(env({ LLM_PROVIDER: "local", LLM_MODEL: "llama3.1:8b" }));
    expect(modelFor("claude-haiku-4-5", c)).toBe("llama3.1:8b");
  });
});

describe("Chat Completions format", () => {
  it("system becomes the first message; text blocks become plain text", () => {
    const r = toChatRequest({ model: "claude-sonnet-5", max_tokens: 100, system: "Be brief.", messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }] }, local);
    expect(r.model).toBe("qwen2.5:14b");
    expect(r.messages).toEqual([{ role: "system", content: "Be brief." }, { role: "user", content: "Hi" }]);
  });
  it("completeOpenAI answers in the Anthropic SDK's shape", async () => {
    let url = "";
    const fake = (async (u: string) => { url = u; return new Response(JSON.stringify({ choices: [{ message: { content: "Hello" }, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 3 } })); }) as unknown as typeof fetch;
    const r = await completeOpenAI({ model: "claude-haiku-4-5", max_tokens: 10, messages: [{ role: "user", content: "Hi" }] }, local, fake);
    expect(url).toBe("http://ollama:11434/v1/chat/completions");
    expect(r.content[0].text).toBe("Hello");
    expect(r.usage).toEqual({ input_tokens: 12, output_tokens: 3 });
    expect(r.stop_reason).toBe("end_turn");
  });
  it("streamOpenAI streams the text and reads the usage", async () => {
    const sse = ['data: {"choices":[{"delta":{"content":"Car"}}]}', 'data: {"choices":[{"delta":{"content":"rick"},"finish_reason":"stop"}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":50,"completion_tokens":2}}', "data: [DONE]", ""].join("\n\n");
    const fake = (async () => new Response(sse)) as unknown as typeof fetch;
    const parts: string[] = [];
    const r = await streamOpenAI({ model: "claude-sonnet-5", max_tokens: 10, system: "s", messages: [] }, { onText: (t) => parts.push(t) }, local, fake);
    expect(parts.join("")).toBe("Carrick");
    expect(r.text).toBe("Carrick");
    expect(r.web).toEqual([]);
    expect(r.usage).toEqual({ input_tokens: 50, output_tokens: 2, web_searches: 0 });
  });
});
