"use node";

import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { Doc } from "./_generated/dataModel";
import { r2 } from "./r2";
import { CompilationMetadata } from "./cortexConfig";
import { PromptMode, renderSystemPrompt } from "./prompts";
import { getSavedChatModel } from "./chatModels";

// =============================================================================
// Types
// =============================================================================

type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

interface ApiMessage {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
}

// =============================================================================
// Context Preparation
// =============================================================================

/**
 * Build the API messages array for a chat generation request.
 *
 * Reads the session snapshot and recent messages, resolves R2 image URLs,
 * and returns everything the HTTP streaming endpoint needs to call Cortex.
 *
 * Runs as a Node.js action because the R2 component requires the Node runtime.
 */
export const prepareContext = internalAction({
  args: {
    sessionId: v.id("sessions"),
    assistantMessageId: v.id("messages"),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{
    apiMessages: ApiMessage[];
    systemInstruction: string;
    compilation?: string;
    cacheName?: string;
    userId: string;
    personaId?: string;
    personaName?: string;
    requestId: string;
    compilationMetadata?: CompilationMetadata;
    promptMode: PromptMode;
    promptFormatVersion?: string;
    productContractVersion?: string;
    voicePromptVersion?: string;
    personaPromptSource?: string;
  }> => {
    const session: Doc<"sessions"> | null = await ctx.runQuery(
      internal.sessions.get,
      { id: args.sessionId },
    );

    if (!session) {
      throw new Error("Session not found");
    }

    const history: Doc<"messages">[] = await ctx.runQuery(
      internal.messages.getBySession,
      { sessionId: args.sessionId },
    );

    const assistantMessage = history.find(
      (message) => message._id === args.assistantMessageId,
    );
    if (!assistantMessage || assistantMessage.role !== "assistant") {
      throw new Error("Assistant message not found in session");
    }

    const promptMode: PromptMode = session.promptSnapshot
      ? (session.promptMode ?? "legacy")
      : "legacy";
    const baseSystemPrompt = session.promptSnapshot
      ? renderSystemPrompt(promptMode, session.promptSnapshot)
      : session.cachedSystemPrompt;

    if (baseSystemPrompt === undefined) {
      throw new Error("Session prompt configuration is missing");
    }

    const currentDateTime = new Date().toLocaleString("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZoneName: "short",
    });

    // Read compiled knowledge from user_knowledge_cache (single source of truth),
    // falling back to historical sessions that still contain the old field.
    const knowledgeCache = await ctx.runQuery(
      internal.userKnowledgeCache.getByUserId,
      { userId: session.userId },
    );
    const userKnowledge =
      knowledgeCache?.cachedUserKnowledge ?? session.cachedUserKnowledge;

    // Send compilation separately so Cortex can use its cache or inline the
    // full text when that cache is unavailable.
    const systemInstruction = `${baseSystemPrompt}\n\nCurrent date and time: ${currentDateTime}`;

    const filteredHistory = history.filter(
      (m) => m._id !== args.assistantMessageId,
    );
    if (
      !getSavedChatModel(assistantMessage.generationTarget?.model).images &&
      filteredHistory.some((message) => (message.imageKeys?.length ?? 0) > 0)
    ) {
      throw new Error(
        "This model does not support images in the conversation. Choose a model with vision.",
      );
    }

    // Only user/assistant turns — system is passed as its own field.
    const apiMessages: ApiMessage[] = [];

    for (const m of filteredHistory) {
      const hasImages =
        m.role === "user" && m.imageKeys && m.imageKeys.length > 0;

      if (hasImages) {
        const parts: ContentPart[] = [];

        for (const key of m.imageKeys!) {
          const url = await r2.getUrl(key);
          parts.push({ type: "image_url", image_url: { url } });
        }

        if (m.content) {
          parts.push({ type: "text", text: m.content });
        }

        apiMessages.push({ role: "user", content: parts });
      } else {
        apiMessages.push({
          role: m.role as "user" | "assistant",
          content: m.content,
        });
      }
    }

    let personaMeta: { personaId: string; personaName?: string } | null = null;
    try {
      personaMeta = await ctx.runQuery(internal.threads.getPersonaMetadata, {
        threadId: session.threadId,
      });
    } catch (error) {
      console.warn("[chat.prepareContext] Persona metadata lookup failed", {
        sessionId: args.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    const requestId = `gen-${args.sessionId.slice(-6)}-${Date.now().toString(36)}`;

    const compilationMetadata =
      knowledgeCache?.compilationMetadata ?? session.compilationMetadata;

    // Gemini explicit cache ID created by Cortex after hydration. When set,
    // the server will serve the compilation from cache (~75% cheaper on
    // repeated tokens) instead of re-processing the inline text.
    const cacheName = knowledgeCache?.cacheName ?? undefined;

    console.log("[chat.prepareContext] Context ready", {
      requestId,
      sessionId: args.sessionId,
      historyCount: filteredHistory.length,
      hasUserKnowledge: !!userKnowledge,
      knowledgeSource: knowledgeCache?.cachedUserKnowledge
        ? "user_knowledge_cache"
        : "session",
      systemInstructionLength: systemInstruction.length,
      compilationLength: userKnowledge?.length ?? 0,
      hasCacheName: !!cacheName,
      messagesWithImages: filteredHistory.filter(
        (m) => m.imageKeys && m.imageKeys.length > 0,
      ).length,
      promptMode,
      voicePromptVersion: session.promptSnapshot?.personalityVersion,
    });

    return {
      apiMessages,
      systemInstruction,
      compilation: userKnowledge ?? undefined,
      cacheName,
      userId: session.userId,
      personaId: personaMeta?.personaId,
      personaName: personaMeta?.personaName,
      requestId,
      compilationMetadata,
      promptMode,
      promptFormatVersion: session.promptSnapshot?.formatVersion,
      productContractVersion: session.promptSnapshot?.productContractVersion,
      voicePromptVersion: session.promptSnapshot?.personalityVersion,
      personaPromptSource: session.promptSnapshot?.personaSource,
    };
  },
});
