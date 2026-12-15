import { generationConfigValidator } from "./prompts";
import { v } from "convex/values";
import {
  query,
  mutation,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { getOrCreateUser, getCurrentUser } from "./users";
import {
  getOrCreateActiveSession,
  touchSession,
  SESSION_STALE_THRESHOLD_MS,
} from "./sessions";
import { checkDailyUsage } from "./usageLimits";
import { r2 } from "./r2";
import { pdfValidator } from "./schema";
import { getAssignedChatModel, getSavedChatModel } from "./chatModels";
import { Doc } from "./_generated/dataModel";

/** Only metadata consumed by the chat UI crosses the public query boundary. */
export function publicMessage(message: Doc<"messages">) {
  const {
    generationTarget: _target,
    pdfMessageId: _pdfMessage,
    metadata,
    ...visible
  } = message;
  if (!metadata) return visible;
  const {
    ragEnabled,
    ragNodes,
    ragEdges,
    groundingUsed,
    groundingSources,
    groundingSearchEntryPoint,
  } = metadata;
  return {
    ...visible,
    metadata: {
      ragEnabled,
      ragNodes,
      ragEdges,
      groundingUsed,
      groundingSources,
      groundingSearchEntryPoint,
    },
  };
}

// =============================================================================
// Configuration
// =============================================================================

const MAX_MESSAGE_LENGTH = 10_000;
const DEFAULT_MESSAGE_LIMIT = 50;
const MAX_MESSAGE_LIMIT = 200;
const MAX_FEEDBACK_NOTE_LENGTH = 2_000;
const MAX_FEEDBACK_TAGS = 8;
const MAX_FEEDBACK_TAG_LENGTH = 60;
const MAX_POSTHOG_FEEDBACK_TEXT_LENGTH = 1_000;

function sliceUnicode(text: string, maxLength: number): string {
  return Array.from(text).slice(0, maxLength).join("");
}

function normalizeFeedbackTags(tags?: string[]): string[] {
  if (!tags || tags.length === 0) return [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const trimmed = sliceUnicode(raw.trim(), MAX_FEEDBACK_TAG_LENGTH);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
    if (unique.length >= MAX_FEEDBACK_TAGS) break;
  }
  return unique;
}

function normalizeFeedbackNote(note?: string): string | undefined {
  if (!note) return undefined;
  const trimmed = sliceUnicode(note.trim(), MAX_FEEDBACK_NOTE_LENGTH);
  return trimmed.length > 0 ? trimmed : undefined;
}

function formatPostHogFeedbackText(tags: string[], note?: string): string {
  const parts: string[] = [];
  if (tags.length > 0) parts.push(`[${tags.join(", ")}]`);
  if (note) parts.push(note);
  return sliceUnicode(parts.join(" "), MAX_POSTHOG_FEEDBACK_TEXT_LENGTH);
}

// =============================================================================
// Public Queries
// =============================================================================

export const list = query({
  args: {
    threadId: v.id("threads"),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];

    const thread = await ctx.db.get(args.threadId);
    if (!thread || thread.userId !== user._id) return [];

    const requestedLimit = args.limit ?? DEFAULT_MESSAGE_LIMIT;
    const limit = Math.min(Math.max(1, requestedLimit), MAX_MESSAGE_LIMIT);

    const messages = await ctx.db
      .query("messages")
      .withIndex("by_thread", (q) => q.eq("threadId", args.threadId))
      .order("desc")
      .take(limit);

    return messages.reverse().map(publicMessage); // chronological order
  },
});

// Image uploads use flat keys. Never sign or ingest a private PDF as an image.
function checkImageKey(key: string) {
  if (!/^[a-zA-Z0-9._-]+$/.test(key)) throw new Error("Invalid image key");
}

/** Returns a signed R2 URL for an image key. */
export const getImageUrl = query({
  args: {
    key: v.string(),
  },
  handler: async (ctx, args) => {
    if (!(await ctx.auth.getUserIdentity())) return null;
    checkImageKey(args.key);
    return await r2.getUrl(args.key);
  },
});

/** Inspect the full active-session history, including images outside the visible page. */
export const getModelCapabilities = query({
  args: { threadId: v.id("threads") },
  handler: async (ctx, args) => {
    const user = await getCurrentUser(ctx);
    const thread = await ctx.db.get(args.threadId);
    if (!user || !thread || thread.userId !== user._id)
      return { hasImages: false };
    const acceptsPdf = getAssignedChatModel(user.chatModel).pdf;
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_thread_status", (q) =>
        q.eq("threadId", args.threadId).eq("status", "active"),
      )
      .first();
    if (
      !session ||
      Date.now() - session.lastMessageAt > SESSION_STALE_THRESHOLD_MS
    )
      return { hasImages: false, acceptsPdf };
    const history = await ctx.db
      .query("messages")
      .withIndex("by_session", (q) => q.eq("sessionId", session._id))
      .collect();
    return {
      acceptsPdf,
      hasImages: history.some(
        (message) => (message.imageKeys?.length ?? 0) > 0,
      ),
    };
  },
});

// =============================================================================
// Internal Queries
// =============================================================================

/** All messages for a session in chronological order. */
export const getBySession = internalQuery({
  args: {
    sessionId: v.id("sessions"),
  },
  handler: async (ctx, args) => {
    return ctx.db
      .query("messages")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .order("asc")
      .collect();
  },
});

/** Authorize the stream and resolve the persisted choice, never a client override. */
export const getGenerationTarget = internalQuery({
  args: {
    sessionId: v.id("sessions"),
    threadId: v.id("threads"),
    assistantMessageId: v.id("messages"),
    tokenIdentifier: v.string(),
  },
  handler: async (ctx, args) => {
    const message = await ctx.db.get(args.assistantMessageId);
    const thread = await ctx.db.get(args.threadId);
    const session = await ctx.db.get(args.sessionId);
    const user = thread ? await ctx.db.get(thread.userId) : null;
    if (
      !message ||
      !thread ||
      !session ||
      !user ||
      user.tokenIdentifier !== args.tokenIdentifier ||
      session.userId !== user._id ||
      session.threadId !== thread._id ||
      message.threadId !== thread._id ||
      message.sessionId !== session._id ||
      message.role !== "assistant" ||
      message.completedAt !== undefined
    ) {
      throw new Error("Invalid generation request");
    }
    const model = getSavedChatModel(message.generationTarget?.model);
    return { provider: model.provider, model: model.id };
  },
});

// =============================================================================
// Public Mutations
// =============================================================================

/**
 * Send a user message and schedule AI response generation.
 * Validates input, ensures active session (rotates if stale),
 * and creates a placeholder assistant message for streaming.
 */
export const send = mutation({
  args: {
    threadId: v.id("threads"),
    content: v.string(),
    imageKeys: v.optional(v.array(v.string())),
    pdf: v.optional(pdfValidator),
  },
  handler: async (ctx, args) => {
    const content = args.content.trim();
    const hasImages = args.imageKeys && args.imageKeys.length > 0;

    args.imageKeys?.forEach(checkImageKey);
    if (content.length === 0 && !hasImages && !args.pdf) {
      throw new Error("Message must have content or images");
    }
    if (content.length > MAX_MESSAGE_LENGTH) {
      throw new Error(
        `Message exceeds maximum length of ${MAX_MESSAGE_LENGTH} characters`,
      );
    }

    const user = await getOrCreateUser(ctx);
    const selectedModel = getAssignedChatModel(user.chatModel);
    if (args.pdf) {
      if (!selectedModel.pdf)
        throw new Error("Choose a model that supports PDF files");
      const { key, name } = args.pdf;
      if (
        !key.startsWith(`pdf/${user._id}/`) ||
        !/^[a-f0-9-]{36}\.pdf$/.test(key.slice(`pdf/${user._id}/`.length)) ||
        !name.trim() ||
        name.length > 255
      )
        throw new Error("Invalid PDF attachment");
    }

    // Usage limit check — blocks before any DB writes
    const usageCheck = await checkDailyUsage(ctx, user);
    if (!usageCheck.allowed) {
      // PostHog: track usage limit hit
      await ctx.scheduler.runAfter(0, internal.analytics.capture, {
        distinctId: user._id,
        event: "usage limit reached",
        properties: {
          plan: user.plan ?? "free",
          reason: usageCheck.reason,
        },
      });
      throw new Error(usageCheck.reason);
    }

    const thread = await ctx.db.get(args.threadId);
    if (!thread || thread.userId !== user._id) {
      throw new Error("Thread not found");
    }

    const session = await getOrCreateActiveSession(ctx, thread, user);
    if (!selectedModel.images) {
      const history = await ctx.db
        .query("messages")
        .withIndex("by_session", (q) => q.eq("sessionId", session._id))
        .collect();
      if (
        hasImages ||
        history.some((message) => (message.imageKeys?.length ?? 0) > 0)
      ) {
        throw new Error(
          "This model does not support images in the conversation. Choose a model with vision.",
        );
      }
    }
    const promptMode = "structured";

    const userMessageId = await ctx.db.insert("messages", {
      threadId: args.threadId,
      sessionId: session._id,
      role: "user",
      content,
      type: "text",
      ...(hasImages ? { imageKeys: args.imageKeys } : {}),
      ...(args.pdf && { pdf: args.pdf }),
    });

    // Empty placeholder — content is streamed in by the HTTP /chat endpoint
    const assistantMessageId = await ctx.db.insert("messages", {
      threadId: args.threadId,
      sessionId: session._id,
      role: "assistant",
      content: "",
      type: "text",
      ...(args.pdf && { pdfMessageId: userMessageId }),
      generationTarget: {
        provider: selectedModel.provider,
        model: selectedModel.id,
      },
    });

    await touchSession(ctx, session);

    console.log("[messages.send] Message created — awaiting HTTP stream", {
      userId: user._id,
      threadId: args.threadId,
      sessionId: session._id,
      userMessageId,
      assistantMessageId,
      contentLength: content.length,
      imageCount: args.imageKeys?.length ?? 0,
      model: selectedModel.id,
      provider: selectedModel.provider,
      promptMode,
    });

    return {
      userMessageId,
      assistantMessageId,
      sessionId: session._id,
    };
  },
});

/**
 * Edit the latest completed text message and regenerate its existing response.
 * Older turns and messages with attachments are intentionally immutable.
 */
export const editLastMessageAndResend = mutation({
  args: {
    messageId: v.id("messages"),
    content: v.string(),
  },
  handler: async (ctx, args) => {
    const content = args.content.trim();
    const user = await getOrCreateUser(ctx);

    const originalMessage = await ctx.db.get(args.messageId);
    if (!originalMessage) {
      throw new Error("Message not found");
    }
    if (originalMessage.role !== "user") {
      throw new Error("Only user messages can be edited");
    }

    const thread = await ctx.db.get(originalMessage.threadId);
    if (!thread || thread.userId !== user._id) {
      throw new Error("Not authorized to edit this message");
    }

    if (originalMessage.pdf)
      throw new Error("Messages with a PDF cannot be edited");
    if (originalMessage.imageKeys && originalMessage.imageKeys.length > 0) {
      throw new Error("Messages with images cannot be edited");
    }
    if (content.length === 0) {
      throw new Error("Message content cannot be empty");
    }
    if (content.length > MAX_MESSAGE_LENGTH) {
      throw new Error(
        `Message exceeds maximum length of ${MAX_MESSAGE_LENGTH} characters`,
      );
    }

    const usageCheck = await checkDailyUsage(ctx, user);
    if (!usageCheck.allowed) {
      await ctx.scheduler.runAfter(0, internal.analytics.capture, {
        distinctId: user._id,
        event: "usage limit reached",
        properties: {
          plan: user.plan ?? "free",
          reason: usageCheck.reason,
          action: "edit_message",
        },
      });
      throw new Error(usageCheck.reason);
    }

    const followingMessages = await ctx.db
      .query("messages")
      .withIndex("by_thread", (q) =>
        q
          .eq("threadId", originalMessage.threadId)
          .gt("_creationTime", originalMessage._creationTime),
      )
      .order("asc")
      .take(2);
    const pairedAssistant = followingMessages[0];
    if (
      followingMessages.length !== 1 ||
      pairedAssistant?.role !== "assistant"
    ) {
      throw new Error("Only the latest user message can be edited");
    }
    if (pairedAssistant.completedAt === undefined) {
      throw new Error("Cannot edit while the response is still generating");
    }
    if (pairedAssistant.sessionId !== originalMessage.sessionId) {
      throw new Error("The message pair belongs to different sessions");
    }

    const session = await ctx.db.get(originalMessage.sessionId);
    if (!session || session.status !== "active") {
      throw new Error("Messages from closed sessions cannot be edited");
    }
    if (!session.promptSnapshot && session.cachedSystemPrompt === undefined) {
      throw new Error("Session prompt configuration is missing");
    }
    const promptMode = "structured";

    await ctx.db.patch(originalMessage._id, {
      content,
    });
    await ctx.db.patch(pairedAssistant._id, {
      content: "",
      type: "text",
      completedAt: undefined,
      generationConfig: undefined,
      feedback: undefined,
      metadata: undefined,
    });
    await touchSession(ctx, session);

    console.log("[messages.editLastMessageAndResend] Message edited", {
      userId: user._id,
      threadId: originalMessage.threadId,
      userMessageId: originalMessage._id,
      assistantMessageId: pairedAssistant._id,
      sessionId: session._id,
      contentLength: content.length,
      promptMode,
    });

    return {
      userMessageId: originalMessage._id,
      assistantMessageId: pairedAssistant._id,
      sessionId: session._id,
    };
  },
});

/**
 * Delete a message. Only the thread owner can delete messages.
 * If the deleted message is a user message and the next message is an
 * assistant reply (its pair), the assistant message is also deleted.
 */
export const deleteMessage = mutation({
  args: {
    messageId: v.id("messages"),
  },
  handler: async (ctx, args) => {
    const user = await getOrCreateUser(ctx);

    const message = await ctx.db.get(args.messageId);
    if (!message) {
      throw new Error("Message not found");
    }

    // Verify ownership via thread
    const thread = await ctx.db.get(message.threadId);
    if (!thread || thread.userId !== user._id) {
      throw new Error("Not authorized to delete this message");
    }

    // If deleting a user message, also remove the paired assistant response
    if (message.role === "user") {
      const nextMessage = await ctx.db
        .query("messages")
        .withIndex("by_thread", (q) =>
          q
            .eq("threadId", message.threadId)
            .gt("_creationTime", message._creationTime),
        )
        .order("asc")
        .first();

      if (nextMessage?.role === "assistant") {
        await ctx.db.delete(nextMessage._id);
      }
    }

    // If deleting an assistant message, also remove the paired user message before it
    if (message.role === "assistant") {
      const previousMessage = await ctx.db
        .query("messages")
        .withIndex("by_thread", (q) =>
          q
            .eq("threadId", message.threadId)
            .lt("_creationTime", message._creationTime),
        )
        .order("desc")
        .first();

      if (previousMessage?.role === "user") {
        await ctx.db.delete(previousMessage._id);
      }
    }

    await ctx.db.delete(args.messageId);

    console.log("[messages.deleteMessage] Deleted", {
      messageId: args.messageId,
      role: message.role,
      threadId: message.threadId,
    });
  },
});

/**
 * Report a client-side stream failure. Marks the assistant message as error
 * so the UI stops showing "generating" and displays a retry-friendly message.
 * Only the thread owner can call this.
 */
export const reportStreamFailure = mutation({
  args: {
    messageId: v.id("messages"),
    errorMessage: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await getOrCreateUser(ctx);

    const message = await ctx.db.get(args.messageId);
    if (!message) {
      return;
    }

    const thread = await ctx.db.get(message.threadId);
    if (!thread || thread.userId !== user._id) {
      throw new Error("Not authorized to report failure for this message");
    }

    if (message.role !== "assistant") {
      throw new Error("Can only report failure for assistant messages");
    }

    // Don't overwrite a message the server already finalized
    if (message.completedAt !== undefined) {
      console.log(
        "[messages.reportStreamFailure] Skipped — already finalized",
        {
          messageId: args.messageId,
        },
      );
      return;
    }

    const errorContent =
      args.errorMessage ??
      "I'm having trouble responding right now. Please try again.";

    await ctx.db.patch(args.messageId, {
      type: "error",
      content: errorContent,
      metadata: { errorCode: "CLIENT_STREAM_FAILURE" },
      completedAt: Date.now(),
    });

    console.log("[messages.reportStreamFailure] Marked as failed", {
      messageId: args.messageId,
      threadId: message.threadId,
    });
  },
});

/**
 * Save or clear 👍/👎 feedback (with optional tags and free-text note on 👎)
 * on a completed assistant message, and emit PostHog LLM Analytics events
 * ($ai_metric / $ai_feedback) linked to the message's traceId.
 */
export const setFeedback = mutation({
  args: {
    messageId: v.id("messages"),
    rating: v.union(v.literal("up"), v.literal("down"), v.null()),
    tags: v.optional(v.array(v.string())),
    note: v.optional(v.string()),
    surface: v.optional(v.union(v.literal("web"), v.literal("mobile"))),
  },
  handler: async (ctx, args) => {
    const user = await getOrCreateUser(ctx);

    const message = await ctx.db.get(args.messageId);
    if (!message) {
      throw new Error("Message not found");
    }

    const thread = await ctx.db.get(message.threadId);
    if (!thread || thread.userId !== user._id) {
      throw new Error("Not authorized to rate this message");
    }

    if (message.role !== "assistant") {
      throw new Error("Feedback is only supported for assistant messages");
    }
    if (message.type === "error") {
      throw new Error("Cannot rate error messages");
    }
    if (message.completedAt === undefined) {
      throw new Error("Cannot rate a message while it is still generating");
    }

    const previous = message.feedback;
    const nextRating = args.rating ?? undefined;
    const nextTags =
      nextRating === "down" ? normalizeFeedbackTags(args.tags) : [];
    const nextNote =
      nextRating === "down" ? normalizeFeedbackNote(args.note) : undefined;

    const nextFeedback = nextRating
      ? {
          rating: nextRating,
          ...(nextTags.length > 0 ? { tags: nextTags } : {}),
          ...(nextNote !== undefined ? { note: nextNote } : {}),
          updatedAt: Date.now(),
        }
      : undefined;

    await ctx.db.patch(args.messageId, {
      feedback: nextFeedback,
    });

    const ratingChanged = previous?.rating !== nextRating;
    const prevTags = previous?.tags ?? [];
    const tagsChanged =
      nextTags.length !== prevTags.length ||
      nextTags.some((tag, index) => tag !== prevTags[index]);
    const noteChanged = nextNote !== previous?.note;
    const hasDetails = nextTags.length > 0 || nextNote !== undefined;
    const detailsChanged =
      nextRating === "down" && hasDetails && (tagsChanged || noteChanged);

    if (ratingChanged || detailsChanged) {
      const [persona, session] = await Promise.all([
        ctx.db.get(thread.personaId),
        ctx.db.get(message.sessionId),
      ]);
      const config = message.generationConfig ?? {
        promptMode: session?.promptMode,
        voicePromptVersion: session?.promptSnapshot?.personalityVersion,
        productContractVersion: session?.promptSnapshot?.productContractVersion,
        personaPromptSource: session?.promptSnapshot?.personaSource,
      };
      const sharedProps: Record<string, unknown> = {
        message_id: message._id,
        thread_id: message.threadId,
        session_id: message.sessionId,
        persona_id: thread.personaId,
        ...(persona?.name ? { persona_name: persona.name } : {}),
        ...(message.metadata?.model ? { model: message.metadata.model } : {}),
        ...(message.metadata?.provider
          ? { provider: message.metadata.provider }
          : {}),
        ...(message.metadata?.usedFallback !== undefined
          ? { used_fallback: message.metadata.usedFallback }
          : {}),
        ...(config.promptMode ? { prompt_mode: config.promptMode } : {}),
        ...(config.voicePromptVersion
          ? { voice_prompt_version: config.voicePromptVersion }
          : {}),
        ...(config.productContractVersion
          ? { product_contract_version: config.productContractVersion }
          : {}),
        ...(config.personaPromptSource
          ? { persona_prompt_source: config.personaPromptSource }
          : {}),
        ...(args.surface ? { surface: args.surface } : {}),
      };

      await ctx.scheduler.runAfter(0, internal.analytics.captureAiFeedback, {
        distinctId: user._id,
        traceId: message.metadata?.traceId,
        ...(ratingChanged
          ? {
              ratingValue:
                nextRating === "up" ? 1 : nextRating === "down" ? -1 : 0,
            }
          : {}),
        ...(detailsChanged
          ? {
              feedbackText: formatPostHogFeedbackText(nextTags, nextNote),
              ...(nextTags.length > 0 ? { feedbackTags: nextTags } : {}),
            }
          : {}),
        properties: sharedProps,
      });
    }

    return nextFeedback ?? null;
  },
});

/**
 * Re-generate the assistant response for a given user message.
 * If a paired assistant message exists (and is not currently streaming),
 * it is deleted first. A fresh placeholder is created so the client can
 * kick off a new streaming request.
 */
export const resend = mutation({
  args: {
    userMessageId: v.id("messages"),
  },
  handler: async (ctx, args) => {
    const user = await getOrCreateUser(ctx);

    // Usage limit check — blocks before creating new assistant placeholder
    const usageCheck = await checkDailyUsage(ctx, user);
    if (!usageCheck.allowed) {
      // PostHog: track usage limit hit on resend
      await ctx.scheduler.runAfter(0, internal.analytics.capture, {
        distinctId: user._id,
        event: "usage limit reached",
        properties: {
          plan: user.plan ?? "free",
          reason: usageCheck.reason,
          action: "resend",
        },
      });
      throw new Error(usageCheck.reason);
    }

    const userMessage = await ctx.db.get(args.userMessageId);
    if (!userMessage) {
      throw new Error("Message not found");
    }
    if (userMessage.role !== "user") {
      throw new Error("Can only resend user messages");
    }

    const thread = await ctx.db.get(userMessage.threadId);
    if (!thread || thread.userId !== user._id) {
      throw new Error("Not authorized");
    }

    const session = await ctx.db.get(userMessage.sessionId);
    if (!session) {
      throw new Error("Session not found");
    }
    if (!session.promptSnapshot && session.cachedSystemPrompt === undefined) {
      throw new Error("Session prompt configuration is missing");
    }

    const promptMode = "structured";

    const nextMessage = await ctx.db
      .query("messages")
      .withIndex("by_thread", (q) =>
        q
          .eq("threadId", userMessage.threadId)
          .gt("_creationTime", userMessage._creationTime),
      )
      .order("asc")
      .first();

    // A retry belongs to its original experiment, even if the user assignment changed.
    const selectedModel = getSavedChatModel(
      nextMessage?.generationTarget?.model,
    );
    if (userMessage.pdf && !selectedModel.pdf)
      throw new Error("Unsupported PDF model");
    // Reject an incompatible retry before deleting the existing response.
    if (!selectedModel.images) {
      const history = await ctx.db
        .query("messages")
        .withIndex("by_session", (q) => q.eq("sessionId", session._id))
        .collect();
      if (history.some((message) => (message.imageKeys?.length ?? 0) > 0)) {
        throw new Error(
          "This model does not support images in the conversation. Choose a model with vision.",
        );
      }
    }

    if (nextMessage && nextMessage.role === "assistant") {
      if (nextMessage.completedAt === undefined) {
        throw new Error("Cannot retry while the response is still generating");
      }
      await ctx.db.delete(nextMessage._id);
    }

    const assistantMessageId = await ctx.db.insert("messages", {
      threadId: userMessage.threadId,
      sessionId: userMessage.sessionId,
      ...(userMessage.pdf && { pdfMessageId: userMessage._id }),
      role: "assistant",
      content: "",
      type: "text",
      generationTarget: {
        provider: selectedModel.provider,
        model: selectedModel.id,
      },
    });

    if (session.status === "closed") {
      await ctx.db.patch(userMessage.threadId, { lastMessageAt: Date.now() });
    } else {
      await touchSession(ctx, session);
    }

    console.log("[messages.resend] Re-generating response", {
      userMessageId: args.userMessageId,
      deletedPreviousId:
        nextMessage?.role === "assistant" ? nextMessage._id : null,
      assistantMessageId,
      threadId: userMessage.threadId,
      promptMode,
    });

    return {
      assistantMessageId,
      sessionId: userMessage.sessionId,
    };
  },
});

// =============================================================================
// Internal Mutations
// =============================================================================

/**
 * Persist final content + metadata in a single atomic write.
 * Called by the HTTP streaming endpoint when generation completes (or on tab close).
 */
export const finalizeGeneration = internalMutation({
  args: {
    generationConfig: v.optional(generationConfigValidator),
    id: v.id("messages"),
    content: v.string(),
    metadata: v.object({
      model: v.optional(v.string()),
      provider: v.optional(
        v.union(v.literal("vertex"), v.literal("openrouter")),
      ),
      promptTokens: v.optional(v.number()),
      completionTokens: v.optional(v.number()),
      totalTokens: v.optional(v.number()),
      thoughtsTokens: v.optional(v.number()),
      cachedTokens: v.optional(v.number()),
      ragEnabled: v.optional(v.boolean()),
      ragNodes: v.optional(v.number()),
      ragEdges: v.optional(v.number()),
      ragSearchMs: v.optional(v.number()),
      ragContextChars: v.optional(v.number()),
      groundingEnabled: v.optional(v.boolean()),
      groundingUsed: v.optional(v.boolean()),
      groundingQueryCount: v.optional(v.number()),
      groundingSourceCount: v.optional(v.number()),
      groundingSupportCount: v.optional(v.number()),
      groundingSearchEntryPoint: v.optional(v.string()),
      groundingSources: v.optional(
        v.array(
          v.object({
            title: v.string(),
            uri: v.string(),
          }),
        ),
      ),
      cost: v.optional(v.number()),
      latencyMs: v.optional(v.number()),
      finishReason: v.optional(v.string()),
      usedFallback: v.optional(v.boolean()),
      traceId: v.optional(v.string()),
    }),
    completedAt: v.number(),
  },
  handler: async (ctx, args) => {
    const message = await ctx.db.get(args.id);
    if (!message) {
      console.log("[messages.finalizeGeneration] Message was deleted", {
        messageId: args.id,
      });
      return;
    }

    await ctx.db.patch(args.id, {
      type: "text",
      content: args.content,
      generationConfig: args.generationConfig,
      metadata: args.metadata,
      completedAt: args.completedAt,
    });

    console.log("[messages.finalizeGeneration] Generation persisted", {
      messageId: args.id,
      contentLength: args.content.length,
      model: args.metadata.model,
      tokens: args.metadata.totalTokens,
      latencyMs: args.metadata.latencyMs,
      finishReason: args.metadata.finishReason,
    });
  },
});

/** Mark a message as failed. User sees friendly error; technical details go in metadata. */
export const markAsError = internalMutation({
  args: {
    id: v.id("messages"),
    errorMessage: v.string(),
    metadata: v.optional(
      v.object({
        error: v.optional(v.string()),
        errorCode: v.optional(v.string()),
        latencyMs: v.optional(v.number()),
      }),
    ),
    completedAt: v.number(),
  },
  handler: async (ctx, args) => {
    const message = await ctx.db.get(args.id);
    if (!message) {
      console.error("[messages.markAsError] Message not found", {
        messageId: args.id,
      });
      return;
    }

    await ctx.db.patch(args.id, {
      type: "error",
      content: args.errorMessage,
      metadata: args.metadata,
      completedAt: args.completedAt,
    });

    console.error("[messages.markAsError] Generation failed", {
      messageId: args.id,
      error: args.metadata?.error,
      errorCode: args.metadata?.errorCode,
      latencyMs: args.metadata?.latencyMs,
    });
  },
});
