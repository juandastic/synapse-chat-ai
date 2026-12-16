import { expect, it } from "vitest";
import {
  createPromptSnapshot,
  resolveSessionPrompt,
  SYNAPSE_VOICE_VERSION,
  PRODUCT_CONTRACT_VERSION,
} from "../convex/prompts";
import { chatFixture, api, internal } from "./helpers";
const snapshot = createPromptSnapshot({
  legacyPersonaPrompt: "Legacy",
  structuredRolePrompt: "Focus on the creative process.",
  language: "Español",
  customInstructions: "Usa frases cortas.",
});
it.each([
  "synapse-voice-v1.0.0",
  "synapse-voice-v2.0.0",
  "synapse-voice-v2.1.0",
  undefined,
])("always uses the shared voice for %s", (personalityVersion) => {
  const input = {
    ...snapshot,
    personalityVersion,
    productContractVersion: "product-contract-v1.0.0",
  };
  const result = resolveSessionPrompt({ promptSnapshot: input });
  expect(result.voicePromptVersion).toBe(SYNAPSE_VOICE_VERSION);
  expect(result.productContractVersion).toBe(PRODUCT_CONTRACT_VERSION);
  expect(result.systemInstruction).toBe(
    resolveSessionPrompt({ promptSnapshot: snapshot }).systemInstruction,
  );
  for (const part of [
    snapshot.personaPrompt,
    snapshot.language,
    snapshot.customInstructions!,
    "Do not diagnose",
    "silently set aside",
    "Honor requests for brevity",
    "invite exploration",
  ])
    expect(result.systemInstruction).toContain(part);
  expect(input.personalityVersion).toBe(personalityVersion);
});
it("wraps pre-snapshot instructions in the current contract", () => {
  const prompt = resolveSessionPrompt({
    cachedSystemPrompt: "Persona antigua. Responde en español.",
  });
  expect(prompt.systemInstruction).toContain(
    "Persona antigua. Responde en español.",
  );
  expect(prompt.systemInstruction).toContain("# Synapse Voice");
  expect(prompt.systemInstruction).not.toContain("undefined");
  expect(() => resolveSessionPrompt({})).toThrow("missing");
});
it("regenerates an old turn with the current voice and original persona", async () => {
  const f = await chatFixture();
  const turn = await f.send("Estoy pensando en una idea");
  await f.finish(turn.assistantMessageId);
  const old = {
    ...snapshot,
    personalityVersion: "synapse-voice-v2.2.0",
    productContractVersion: "product-contract-v2.0.0",
  };
  await f.t.run((ctx) => ctx.db.patch(turn.sessionId, { promptSnapshot: old }));
  const retry = await f.owner.mutation(api.messages.resend, {
    userMessageId: turn.userMessageId,
  });
  const context = await f.t.action(internal.chat.prepareContext, retry);
  expect(context.voicePromptVersion).toBe(SYNAPSE_VOICE_VERSION);
  expect(context.productContractVersion).toBe(PRODUCT_CONTRACT_VERSION);
  expect(context.systemInstruction).toContain("compare plausible explanations");
  expect(context.systemInstruction).toContain("Never invent a mechanism");
  expect(context.systemInstruction).not.toContain("menu of interpretations");
  expect(context.systemInstruction).toContain(snapshot.personaPrompt);
  expect(context.systemInstruction).toContain("silently set aside");
  expect(context.systemInstruction).not.toContain(
    "a few short paragraphs usually suffice",
  );
  expect(context.apiMessages).toEqual([
    { role: "user", content: "Estoy pensando en una idea" },
  ]);
  expect(
    (await f.t.run((ctx) => ctx.db.get(turn.sessionId)))?.promptSnapshot,
  ).toEqual(old);
});
