import { expect, it, vi } from "vitest";
import {
  PRODUCT_CONTRACT_VERSION,
  SYNAPSE_VOICE_VERSION,
} from "../convex/prompts";
import { chatFixture } from "./helpers";

// Telemetry is an external boundary. Context, auth, persistence and usage stay real.
vi.mock("posthog-node", () => ({
  PostHog: class {
    async captureImmediate() {}
    async shutdown() {}
  },
}));

async function runStream(
  model:
    | "openai/gpt-6.3-astra"
    | "gemini-3.1-pro-preview"
    | "gemini-4-carbon"
    | "gemini-4-neon"
    | "openai/gpt-6.1-sol",
  responses: Array<string | Uint8Array[]>,
  previous = false,
) {
  vi.stubEnv("SYNAPSE_CORTEX_API_SECRET", "test-secret");
  const f = await chatFixture({ chatModel: model });
  if (previous) {
    const earlier = await f.send("What about Tuesday?", ["private.jpg"]);
    await f.finish(earlier.assistantMessageId, "The deadline?");
    vi.setSystemTime(Date.now() + 4 * 3600000);
  }
  const turn = await f.send();
  await f.t.run((ctx) =>
    ctx.db.insert("user_knowledge_cache", {
      userId: f.userId,
      cachedUserKnowledge: "Memory",
      cacheName: "cachedContents/vertex",
      lastUpdatedAt: Date.now(),
    }),
  );
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      requests.push(JSON.parse(init.body));
      const body = responses[requests.length - 1];
      if (body === undefined) throw new Error("Unexpected fallback call");
      return new Response(
        typeof body === "string"
          ? body
          : new ReadableStream({
              start(controller) {
                body.forEach((chunk) => controller.enqueue(chunk));
                controller.close();
              },
            }),
      );
    }),
  );
  const response = await f.owner.fetch("/chat", {
    method: "POST",
    body: JSON.stringify({
      threadId: f.threadId,
      sessionId: turn.sessionId,
      assistantMessageId: turn.assistantMessageId,
    }),
  });
  const text = await response.text();
  const message = await f.t.run((ctx) => ctx.db.get(turn.assistantMessageId));
  return { ...f, requests, text, message, turn };
}
const failure =
  'data: {"error":{"message":"Provider unavailable","code":502}}\n\n';
const success =
  'data: {"model":"gemini-3-flash-preview","choices":[{"delta":{"content":"Hello"}}]}\n\n' +
  'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}\n\n' +
  "data: [DONE]\n\n";

it("OpenRouter failures are recorded without any Gemini fallback or cache ID", async () => {
  const result = await runStream("openai/gpt-6.1-sol", [failure]);
  expect(result.requests).toHaveLength(1);
  expect(result.requests[0]).toMatchObject({
    model: "openai/gpt-6.1-sol",
    provider: "openrouter",
    compilation: "Memory",
  });
  expect(result.requests[0]).not.toHaveProperty("cache_name");
  expect(result.message).toMatchObject({
    type: "error",
    metadata: { errorCode: "PROVIDER_ERROR" },
  });
  expect(result.text).toBe("");
});

it("Gemini preserves its Flash fallback and cached-content request", async () => {
  const result = await runStream("gemini-3.1-pro-preview", [failure, success]);
  expect(result.message?.generationConfig?.voicePromptVersion).toBe(
    SYNAPSE_VOICE_VERSION,
  );
  expect(result.requests.map((r) => r.model)).toEqual([
    "gemini-3.1-pro-preview",
    "gemini-3-flash-preview",
  ]);
  expect(result.requests[0].cache_name).toBe("cachedContents/vertex");
  expect(typeof result.requests[0].trace_id).toBe("string");
  expect(result.requests[1].trace_id).toBe(result.requests[0].trace_id);
  expect(result.requests[0].trace_properties).toMatchObject({
    message_id: result.turn.assistantMessageId,
    thread_id: result.threadId,
    persona_id: result.personaId,
  });
  expect(result.text).toBe("Hello");
  expect(result.message).toMatchObject({
    type: "text",
    content: "Hello",
    metadata: {
      usedFallback: true,
      traceId: result.requests[0].trace_id,
    },
  });
});

it.each([
  { model: "openai/gpt-6.3-astra" as const, provider: "openrouter" },
  { model: "openai/gpt-6.1-sol" as const, provider: "openrouter" },
  { model: "gemini-4-carbon" as const, provider: "vertex" },
  { model: "gemini-4-neon" as const, provider: "vertex" },
])(
  "$model output persists its model, provider, cost and RAG usage",
  async ({ model, provider }) => {
    const result = await runStream(model, [
      `data: {"model":"${model}","choices":[{"delta":{"content":"Answer"}}]}\n\n` +
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"cost":0.01,"rag_enabled":true,"rag_nodes":3,"thoughts_tokens":42}}\n\n' +
        "data: [DONE]\n\n",
    ]);
    expect(result.requests).toHaveLength(1);
    expect(result.requests[0]).toMatchObject({
      model,
      provider,
      compilation: "Memory",
      system_instruction: expect.stringContaining(
        "compare plausible explanations",
      ),
    });
    expect(result.message?.generationConfig).toMatchObject({
      productContractVersion: PRODUCT_CONTRACT_VERSION,
      voicePromptVersion: SYNAPSE_VOICE_VERSION,
    });
    expect(result.message?.generationTarget).toEqual({ model, provider });
    expect(result.text).toBe("Answer");
    expect(result.message?.metadata).toMatchObject({
      provider,
      model,
      cost: 0.01,
      ragNodes: 3,
      thoughtsTokens: 42,
      usedFallback: false,
      traceId: result.requests[0].trace_id,
    });
  },
);

it("parses fragmented SSE and UTF-8 then records usage once", async () => {
  const bytes = new TextEncoder().encode(success.replace("Hello", "Hola 👋"));
  // One byte per chunk splits JSON lines, delimiters and multibyte characters.
  const result = await runStream("gemini-3.1-pro-preview", [
    Array.from(bytes, (byte) => new Uint8Array([byte])),
  ]);
  expect(result.text).toBe("Hola 👋");
  expect(result.message?.content).toBe("Hola 👋");
  expect(result.message?.metadata?.totalTokens).toBe(12);
  const usage = await result.t.run((ctx) =>
    ctx.db.query("monthly_usage").first(),
  );
  expect(usage).toMatchObject({
    totalChatMessages: 1,
    totalInputTokens: 10,
    totalOutputTokens: 2,
  });
});

it("preserves partial output when a provider fails after sending bytes and does not fallback", async () => {
  const result = await runStream("gemini-3.1-pro-preview", [
    success.split("\n\n")[0] + "\n\n" + failure,
  ]);
  expect(result.requests).toHaveLength(1);
  expect(result.text).toBe("Hello");
  expect(result.message).toMatchObject({
    content: "Hello",
    type: "text",
    metadata: { finishReason: "error", usedFallback: false },
  });
});

it("the HTTP endpoint rejects anonymous and foreign requests before calling Cortex", async () => {
  const f = await chatFixture();
  const turn = await f.send();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const init = {
    method: "POST",
    body: JSON.stringify({
      threadId: f.threadId,
      sessionId: turn.sessionId,
      assistantMessageId: turn.assistantMessageId,
    }),
  };
  expect((await f.t.fetch("/chat", init)).status).toBe(401);
  expect((await f.stranger.fetch("/chat", init)).status).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
});

it("sends previous exchanges to Cortex separately, without old attachments or search terms in current messages", async () => {
  const result = await runStream("openai/gpt-6.3-astra", [success], true);
  expect(result.requests[0]).toMatchObject({
    model: "openai/gpt-6.3-astra",
    messages: [{ role: "user", content: "Hello" }],
    previous_session: {
      exchanges: [{ user: "What about Tuesday?", assistant: "The deadline?" }],
    },
  });
  expect(JSON.stringify(result.requests[0])).not.toContain("private.jpg");
});
