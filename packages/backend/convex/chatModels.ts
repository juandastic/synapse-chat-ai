/** Assignable chat choices. Google and memory processing keep their Vertex clients. */
export const CHAT_MODELS = [
  {
    id: "gemini-4-argon",
    name: "Gemini 4 Argon",
    provider: "vertex",
    reasoning: "default",
    images: true,
  },
  {
    id: "openai/gpt-6.1-sol",
    name: "GPT-6.1 Sol",
    provider: "openrouter",
    reasoning: "high",
    images: true,
  },
  {
    id: "anthropic/claude-sonnet-5.5",
    name: "Claude Sonnet 5.5",
    provider: "openrouter",
    reasoning: "high",
    images: true,
  },
  {
    id: "qwen/qwen3.8-27b",
    name: "Qwen3.8 27B",
    provider: "openrouter",
    reasoning: "high",
    images: true,
  },
  {
    id: "moonshotai/kimi-k2.6",
    name: "Kimi K2.6",
    provider: "openrouter",
    reasoning: "thinking",
    images: true,
  },
] as const;

/** Keep users without an explicit assignment on their existing Gemini version. */
export const DEFAULT_CHAT_MODEL = {
  id: "gemini-3.1-pro-preview",
  name: "Gemini 3.1 Pro",
  provider: "vertex",
  reasoning: "default",
  images: true,
} as const;

/** Models retained for stored assignments and historical generation targets. */
export const LEGACY_CHAT_MODELS = [
  {
    id: "qwen/qwen3.8-max-0902",
    name: "Qwen3.8 Max 0902",
    provider: "openrouter",
    reasoning: "high",
    images: true,
  },
  {
    id: "gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    provider: "vertex",
    reasoning: "medium",
    images: true,
  },
  DEFAULT_CHAT_MODEL,
] as const;

export function getChatModel(id: string = DEFAULT_CHAT_MODEL.id) {
  // Older clients can still submit Hydrogen before they receive the updated catalog.
  const selectedId = id === "gemini-4-hydrogen" ? "gemini-4-argon" : id;
  const model =
    CHAT_MODELS.find((entry) => entry.id === selectedId) ??
    (selectedId === DEFAULT_CHAT_MODEL.id ? DEFAULT_CHAT_MODEL : undefined);
  if (!model) throw new Error("Unsupported chat model");
  return model;
}

export function getAssignedChatModel(id: string = DEFAULT_CHAT_MODEL.id) {
  return getChatModel(
    id === LEGACY_CHAT_MODELS[0].id ? "qwen/qwen3.8-27b" : id,
  );
}

export function getSavedChatModel(id: string = DEFAULT_CHAT_MODEL.id) {
  return (
    LEGACY_CHAT_MODELS.find((entry) => entry.id === id) ?? getChatModel(id)
  );
}
