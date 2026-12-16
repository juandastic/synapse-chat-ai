import { describe, expect, it } from "vitest";
import {
  CHAT_MODELS,
  DEFAULT_CHAT_MODEL,
  getChatModel,
  getSavedChatModel,
} from "../convex/chatModels";
import { api, internal, chatFixture } from "./helpers";

describe("model assignment and blind evaluation", () => {
  it("defaults to GPT-6.3 Astra Medium, retires Argon, and rejects unapproved IDs", () => {
    expect(getChatModel()).toEqual(DEFAULT_CHAT_MODEL);
    expect(getChatModel()).toMatchObject({
      id: "openai/gpt-6.3-astra",
      provider: "openrouter",
      reasoning: "medium",
      images: true,
    });
    expect(CHAT_MODELS.map((model) => model.id)).toEqual([
      "gemini-4-carbon",
      "gemini-4-neon",
      "gemini-3.1-pro-preview",
      "openai/gpt-6.3-astra",
    ]);
    expect(getChatModel("gemini-4-argon")).toEqual(DEFAULT_CHAT_MODEL);
    expect(getChatModel("gemini-4-hydrogen")).toEqual(DEFAULT_CHAT_MODEL);
    expect(getChatModel("gemini-4-carbon")).toMatchObject({
      provider: "vertex",
      reasoning: "medium",
    });
    expect(getChatModel("gemini-4-neon").reasoning).toBe("high");
    for (const id of [
      "openai/gpt-6.1-sol",
      "anthropic/claude-sonnet-5.5",
      "moonshotai/kimi-k2.6",
      "qwen/qwen3.8-27b",
      "openrouter/auto",
      "qwen/qwen3.7-max",
      "qwen/qwen3.8-max-0902",
      "deepseek/deepseek-v4-pro-0813",
    ]) {
      expect(() => getChatModel(id)).toThrow(/Unsupported/);
    }
    expect(CHAT_MODELS.every((model) => model.images && model.pdf)).toBe(true);
  });

  it.each(CHAT_MODELS)(
    "persists $id and routes the next turn to it",
    async ({ id, provider }) => {
      const f = await chatFixture({ modelSelectorEnabled: true });
      await f.owner.mutation(api.users.setChatModel, { model: id });
      expect(await f.owner.query(api.users.getChatSettings, {})).toMatchObject({
        model: id,
        selectedModel: { id, provider },
        models: [...CHAT_MODELS],
      });
      const turn = await f.send();
      expect(
        (await f.t.run((ctx) => ctx.db.get(turn.assistantMessageId)))
          ?.generationTarget,
      ).toEqual({ model: id, provider });
    },
  );

  it.each([
    [undefined, false],
    [undefined, true],
    ["gemini-4-argon", false],
    ["gemini-4-argon", true],
    ["gemini-4-hydrogen", false],
    ["gemini-4-hydrogen", true],
    ["openai/gpt-6.3-astra", false],
    ["openai/gpt-6.3-astra", true],
    ["gemini-4-neon", false],
    ["gemini-4-neon", true],
  ] as const)(
    "selects the correct model on new turns for stored %s with selector visibility %s",
    async (chatModel, modelSelectorEnabled) => {
      const expected =
        chatModel === "gemini-4-neon"
          ? getChatModel("gemini-4-neon")
          : DEFAULT_CHAT_MODEL;
      const f = await chatFixture({
        chatModel,
        modelSelectorEnabled,
      });
      expect(await f.owner.query(api.users.getChatSettings, {})).toEqual({
        modelSelectorEnabled,
        model: modelSelectorEnabled ? expected.id : null,
        selectedModel: modelSelectorEnabled ? expected : null,
        models: modelSelectorEnabled ? [...CHAT_MODELS] : [],
      });
      const turn = await f.send();
      expect(
        (await f.t.run((ctx) => ctx.db.get(turn.assistantMessageId)))
          ?.generationTarget,
      ).toEqual({ provider: expected.provider, model: expected.id });
    },
  );

  it.each([false, true])(
    "uses 27B for stored Max assignments when selector visibility is %s",
    async (modelSelectorEnabled) => {
      const f = await chatFixture({
        chatModel: "qwen/qwen3.8-max-0902",
        modelSelectorEnabled,
      });
      expect(await f.owner.query(api.users.getChatSettings, {})).toEqual({
        modelSelectorEnabled,
        model: modelSelectorEnabled ? "qwen/qwen3.8-27b" : null,
        selectedModel: modelSelectorEnabled
          ? getSavedChatModel("qwen/qwen3.8-27b")
          : null,
        models: modelSelectorEnabled ? [...CHAT_MODELS] : [],
      });
      const turn = await f.send("Describe this photo", ["photo.png"]);
      expect(
        (await f.t.run((ctx) => ctx.db.get(turn.assistantMessageId)))
          ?.generationTarget,
      ).toEqual({ provider: "openrouter", model: "qwen/qwen3.8-27b" });
      if (modelSelectorEnabled) {
        for (const model of ["qwen/qwen3.8-27b", "qwen/qwen3.8-max-0902"]) {
          await expect(
            f.owner.mutation(api.users.setChatModel, { model }),
          ).rejects.toThrow(/Unsupported/);
        }
      }
    },
  );

  it.each([
    {
      model: "qwen/qwen3.8-max-0902",
      provider: "openrouter" as const,
      assignment: "qwen/qwen3.8-27b" as const,
    },
    {
      model: "gemini-3.1-pro-preview",
      provider: "vertex" as const,
      assignment: "gemini-4-neon" as const,
    },
    {
      model: "gemini-4-neon",
      provider: "vertex" as const,
      assignment: "gemini-4-neon" as const,
    },
    {
      model: "gemini-4-hydrogen",
      provider: "vertex" as const,
      assignment: "gemini-4-neon" as const,
    },
    {
      model: "gemini-4-argon",
      provider: "vertex" as const,
      assignment: "gemini-4-neon" as const,
    },
  ])(
    "resolves $model on existing turns, retries and edits after the catalog changes",
    async ({ model, provider, assignment }) => {
      const f = await chatFixture({ chatModel: assignment });
      const turn = await f.send();
      const expectedTarget = ["gemini-4-hydrogen", "gemini-4-argon"].includes(
        model,
      )
        ? { provider: "openrouter", model: "openai/gpt-6.3-astra" }
        : { provider, model };
      const originalTarget = {
        provider,
        model,
      };
      await f.t.run((ctx) =>
        ctx.db.patch(turn.assistantMessageId, {
          generationTarget: originalTarget,
        }),
      );
      expect(
        await f.t.query(internal.messages.getGenerationTarget, {
          sessionId: turn.sessionId,
          assistantMessageId: turn.assistantMessageId,
          threadId: f.threadId,
          tokenIdentifier: "issuer|owner",
        }),
      ).toEqual(expectedTarget);
      await f.finish(turn.assistantMessageId);
      const retry = await f.owner.mutation(api.messages.resend, {
        userMessageId: turn.userMessageId,
      });
      expect(
        (await f.t.run((ctx) => ctx.db.get(retry.assistantMessageId)))
          ?.generationTarget,
      ).toEqual(expectedTarget);
      await f.finish(retry.assistantMessageId);
      const edited = await f.owner.mutation(
        api.messages.editLastMessageAndResend,
        {
          messageId: turn.userMessageId,
          content: "Edited question",
        },
      );
      expect(
        (await f.t.run((ctx) => ctx.db.get(edited.assistantMessageId)))
          ?.generationTarget,
      ).toEqual(expectedTarget);
    },
  );

  it.each([undefined, false, true])(
    "freezes the saved model when selector visibility is %s",
    async (modelSelectorEnabled) => {
      const f = await chatFixture({
        chatModel: "qwen/qwen3.8-27b",
        modelSelectorEnabled,
      });
      const turn = await f.send();
      await f.t.run((ctx) =>
        ctx.db.patch(f.userId, { chatModel: "anthropic/claude-sonnet-5.5" }),
      );
      expect(
        await f.t.query(internal.messages.getGenerationTarget, {
          sessionId: turn.sessionId,
          assistantMessageId: turn.assistantMessageId,
          threadId: f.threadId,
          tokenIdentifier: "issuer|owner",
        }),
      ).toEqual({ provider: "openrouter", model: "qwen/qwen3.8-27b" });
      await f.finish(turn.assistantMessageId);
      const retry = await f.owner.mutation(api.messages.resend, {
        userMessageId: turn.userMessageId,
      });
      expect(
        (await f.t.run((ctx) => ctx.db.get(retry.assistantMessageId)))
          ?.generationTarget,
      ).toEqual({ provider: "openrouter", model: "qwen/qwen3.8-27b" });
    },
  );

  it("historical placeholders without a target resolve to the default model", async () => {
    const f = await chatFixture();
    const turn = await f.send();
    await f.t.run((ctx) =>
      ctx.db.patch(turn.assistantMessageId, { generationTarget: undefined }),
    );
    expect(
      await f.t.query(internal.messages.getGenerationTarget, {
        sessionId: turn.sessionId,
        assistantMessageId: turn.assistantMessageId,
        threadId: f.threadId,
        tokenIdentifier: "issuer|owner",
      }),
    ).toEqual({
      provider: DEFAULT_CHAT_MODEL.provider,
      model: DEFAULT_CHAT_MODEL.id,
    });
  });

  it("keeps hidden assignments private and rejects manual changes", async () => {
    const f = await chatFixture({ chatModel: "anthropic/claude-sonnet-5.5" });
    expect(await f.owner.query(api.users.getChatSettings, {})).toEqual({
      modelSelectorEnabled: false,
      model: null,
      selectedModel: null,
      models: [],
    });
    await expect(
      f.owner.mutation(api.users.setChatModel, { model: "openai/gpt-6.1-sol" }),
    ).rejects.toThrow(/disabled/);
    for (const profile of [
      await f.owner.query(api.users.me, {}),
      await f.owner.mutation(api.users.ensureUser, {}),
      await f.owner.mutation(api.users.updateProfile, { name: "New name" }),
      await f.owner.mutation(api.users.confirmTerms, {}),
      await f.owner.mutation(api.users.setMemoryIntroSeen, {}),
    ]) {
      expect(profile).toHaveProperty("name");
      expect(profile).not.toHaveProperty("chatModel");
      expect(profile).not.toHaveProperty("modelSelectorEnabled");
    }
    expect((await f.t.run((ctx) => ctx.db.get(f.userId)))?.chatModel).toBe(
      "anthropic/claude-sonnet-5.5",
    );
  });

  it("persists a visible selection, rejects unsupported choices, and preserves partial admin updates", async () => {
    const f = await chatFixture({
      chatModel: "gemini-3.1-pro-preview",
      modelSelectorEnabled: true,
    });
    expect(await f.owner.query(api.users.getChatSettings, {})).toEqual({
      modelSelectorEnabled: true,
      model: "gemini-3.1-pro-preview",
      selectedModel: getChatModel("gemini-3.1-pro-preview"),
      models: [...CHAT_MODELS],
    });
    const previous = await f.send();
    expect(
      (await f.t.run((ctx) => ctx.db.get(previous.assistantMessageId)))
        ?.generationTarget?.model,
    ).toBe("gemini-3.1-pro-preview");
    await f.finish(previous.assistantMessageId);
    // Old bundles may still submit a retired Gemini ID.
    for (const model of ["gemini-4-argon", "gemini-4-hydrogen"]) {
      await f.owner.mutation(api.users.setChatModel, { model });
      expect((await f.t.run((ctx) => ctx.db.get(f.userId)))?.chatModel).toBe(
        "openai/gpt-6.3-astra",
      );
    }
    expect(await f.owner.query(api.users.getChatSettings, {})).toEqual({
      modelSelectorEnabled: true,
      model: "openai/gpt-6.3-astra",
      selectedModel: getChatModel("openai/gpt-6.3-astra"),
      models: [...CHAT_MODELS],
    });
    await expect(
      f.owner.mutation(api.users.setChatModel, { model: "openrouter/auto" }),
    ).rejects.toThrow(/Unsupported/);
    await f.t.mutation(internal.users.setUserChatConfig, {
      userId: f.userId,
      modelSelectorEnabled: false,
    });
    expect((await f.t.run((ctx) => ctx.db.get(f.userId)))?.chatModel).toBe(
      "openai/gpt-6.3-astra",
    );
    const turn = await f.send("What is in this photo?", ["photo.png"]);
    expect(
      (await f.t.run((ctx) => ctx.db.get(turn.assistantMessageId)))
        ?.generationTarget?.model,
    ).toBe("openai/gpt-6.3-astra");
  });
});
