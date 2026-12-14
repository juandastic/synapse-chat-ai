import { expect, it } from "vitest";
import { createPromptSnapshot, renderSystemPrompt } from "../convex/prompts";

const persona = {
  legacyPersonaPrompt: "Legacy",
  structuredRolePrompt: "Explore experiences through the user's chosen lens.",
  language: "Español",
  customInstructions: "Usa frases cortas.",
};

it("uses continuity for new sessions without changing previously frozen conversations", () => {
  const current = createPromptSnapshot(persona);
  const historical = {
    ...current,
    productContractVersion: "product-contract-v1.0.0",
    personalityVersion: "synapse-voice-v1.0.0",
  };
  const previous = renderSystemPrompt("structured", historical);
  expect(previous).toContain("follow Synapse Voice");
  expect(previous).toContain("Enter through the exact knot");
  const prompt = renderSystemPrompt("structured", current);
  expect(current.personalityVersion).toBe("synapse-voice-v2.0.0");
  expect(prompt).toContain("Conversational continuity");
  expect(prompt.startsWith("# Product contract v2\n")).toBe(true);
  expect(prompt).toContain("\n\n# Persona role and domain\n");
  expect(prompt).toContain("Do not diagnose");
  expect(prompt).toContain(persona.structuredRolePrompt);
  expect(prompt).toContain(persona.customInstructions);
  expect(prompt).not.toContain("follow Synapse Voice");
  expect(renderSystemPrompt("structured", historical)).toBe(previous);
});
