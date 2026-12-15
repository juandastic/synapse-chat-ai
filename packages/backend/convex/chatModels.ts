export interface ChatModelOption {
  id: string;
  name: string;
  provider: "vertex" | "openrouter";
  reasoning: string;
  images: boolean;
}

/** Assignable chat choices. Google and memory processing keep their Vertex clients. */
export const CHAT_MODELS = [
  {
    id: "openai/gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    provider: "openrouter",
    reasoning: "medium",
    images: true,
    pdf: true,
  },
  {
    id: "gemini-4-neon",
    name: "Gemini 4 Neon",
    provider: "vertex",
    reasoning: "high",
    images: true,
    pdf: true,
  },
  {
    id: "openai/gpt-6.1-sol",
    name: "GPT-6.1 Sol",
    provider: "openrouter",
    reasoning: "high",
    images: true,
    pdf: true,
  },
  {
    id: "anthropic/claude-sonnet-5.5",
    name: "Claude Sonnet 5.5",
    provider: "openrouter",
    reasoning: "high",
    images: true,
    pdf: true,
  },
  {
    id: "qwen/qwen3.8-27b",
    name: "Qwen3.8 27B",
    provider: "openrouter",
    reasoning: "high",
    images: true,
    pdf: false,
  },
  {
    id: "moonshotai/kimi-k2.6",
    name: "Kimi K2.6",
    provider: "openrouter",
    reasoning: "thinking",
    images: true,
    pdf: false,
  },
] as const;

/** Default chat model for users without an explicit assignment. */
export const DEFAULT_CHAT_MODEL = CHAT_MODELS[0];

/** Models retained for stored assignments and historical generation targets. */
export const LEGACY_CHAT_MODELS = [
  {
    id: "qwen/qwen3.8-max-0902",
    name: "Qwen3.8 Max 0902",
    provider: "openrouter",
    reasoning: "high",
    images: true,
    pdf: false,
  },
  {
    id: "gemini-4-argon",
    name: "Gemini 4 Argon",
    provider: "vertex",
    reasoning: "default",
    images: true,
    pdf: true,
  },
  {
    id: "gemini-3.1-pro-preview",
    name: "Gemini 3.1 Pro",
    provider: "vertex",
    reasoning: "default",
    images: true,
    pdf: true,
  },
  {
    id: "gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    provider: "vertex",
    reasoning: "medium",
    images: true,
    pdf: true,
  },
] as const;

function retiredGemini(id: string) {
  return id === "gemini-4-hydrogen" || id === "gemini-4-argon";
}

export function getChatModel(id: string = DEFAULT_CHAT_MODEL.id) {
  // Old clients and stored assignments can still request retired Gemini models.
  const selectedId = retiredGemini(id) ? DEFAULT_CHAT_MODEL.id : id;
  const model =
    CHAT_MODELS.find((entry) => entry.id === selectedId) ??
    (selectedId === "gemini-3.1-pro-preview"
      ? LEGACY_CHAT_MODELS[2]
      : undefined);
  if (!model) throw new Error("Unsupported chat model");
  return model;
}

export function getAssignedChatModel(id: string = DEFAULT_CHAT_MODEL.id) {
  return getChatModel(
    id === LEGACY_CHAT_MODELS[0].id ? "qwen/qwen3.8-27b" : id,
  );
}

export function getSavedChatModel(id: string = DEFAULT_CHAT_MODEL.id) {
  if (retiredGemini(id)) return DEFAULT_CHAT_MODEL;
  return (
    LEGACY_CHAT_MODELS.find((entry) => entry.id === id) ?? getChatModel(id)
  );
}

export const MAX_PDF_BYTES = 10 * 1024 * 1024;
