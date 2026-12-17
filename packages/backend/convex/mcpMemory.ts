import type { ToolCtx } from "@convex-dev/mcp";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  internalAction,
  type QueryCtx,
} from "./_generated/server";
import { CORTEX_API_BASE_URL, HYDRATION_VERSION } from "./cortexConfig";
import { isDemoUser } from "./demo";

const minute = 60000;
const userId = v.id("users");
const operationId = v.id("mcpOperations");
async function requireOwner(ctx: QueryCtx, id: Id<"users">) {
  const owner = await ctx.db.get(id);
  if (!owner || isDemoUser(owner))
    throw new ConvexError("Connection unavailable");
}

export const checkRead = internalMutation({
  args: { userId },
  handler: async (ctx, { userId }) => {
    await requireOwner(ctx, userId);
    const row = await ctx.db
      .query("mcpReadLimits")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    const since = Date.now();
    if (!row)
      return await ctx.db.insert("mcpReadLimits", { userId, since, count: 1 });
    if (since - row.since >= minute)
      return await ctx.db.patch(row._id, { since, count: 1 });
    if (row.count >= 60)
      throw new ConvexError("Read limit reached. Retry in a minute.");
    await ctx.db.patch(row._id, { count: row.count + 1 });
  },
});

type Result = {
  context?: string;
  status?: string;
  success?: boolean;
  userKnowledgeCompilation?: string;
  cacheName?: string | null;
  compilationMetadata?: {
    included_node_ids?: string[];
    included_edge_ids?: string[];
    is_partial?: boolean;
  } | null;
  graphStats?: {
    entity_count: number;
    relationship_count: number;
    total_chars: number;
  } | null;
};
export async function cortexRequest(
  path: string,
  body?: object,
): Promise<Result> {
  const secret = process.env.SYNAPSE_CORTEX_API_SECRET;
  if (!secret) throw new ConvexError("Memory service unavailable");
  const response = await fetch(CORTEX_API_BASE_URL + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "X-API-SECRET": secret },
    body: JSON.stringify(body),
    redirect: "error",
  });
  if (!response.ok) throw new ConvexError("Memory service unavailable");
  return response.json();
}

async function updateCache(
  ctx: Pick<ToolCtx, "runMutation">,
  userId: Id<"users">,
  data: Result,
) {
  const meta = data.compilationMetadata;
  const stats = data.graphStats;
  if (typeof data.userKnowledgeCompilation !== "string")
    throw new ConvexError("Compilation unavailable");
  await ctx.runMutation(internal.userKnowledgeCache.upsert, {
    userId,
    cachedUserKnowledge: data.userKnowledgeCompilation,
    compilationMetadata: meta ?? undefined,
    cacheName: data.cacheName ?? undefined,
  });
  if (stats)
    await ctx.runMutation(internal.userMemory.upsert, {
      userId,
      entityCount: stats.entity_count,
      relationshipCount: stats.relationship_count,
      totalChars: stats.total_chars,
      includedEntityCount: meta?.included_node_ids?.length,
      includedRelationshipCount: meta?.included_edge_ids?.length,
      isPartial: meta?.is_partial,
    });
  return data.userKnowledgeCompilation;
}

// Cortex can supersede or revoke a published compilation between chat sessions.
// Always ask for the latest eligible revision before sharing it with another app.
export async function getCompilation(userId: Id<"users">): Promise<string> {
  const result = await cortexRequest("/hydrate", {
    userId,
    version: HYDRATION_VERSION,
  });
  if (!result.success || typeof result.userKnowledgeCompilation !== "string")
    throw new ConvexError("Compilation unavailable");
  return result.userKnowledgeCompilation;
}

export const enqueue = internalMutation({
  args: {
    userId,
    connectionId: v.string(),
    content: v.string(),
    digest: v.string(),
  },
  handler: async (ctx, { userId, connectionId, content, digest }) => {
    await requireOwner(ctx, userId);
    const previous = await ctx.db
      .query("mcpOperations")
      .withIndex("by_digest", (q) =>
        q.eq("userId", userId).eq("digest", digest),
      )
      .order("desc")
      .first();
    if (
      previous &&
      previous._creationTime > Date.now() - 60 * minute &&
      previous.status !== "failed"
    )
      return { operationId: previous._id, status: previous.status };
    const recent = await ctx.db
      .query("mcpOperations")
      .withIndex("by_user", (q) =>
        q.eq("userId", userId).gte("_creationTime", Date.now() - 60 * minute),
      )
      .take(30);
    if (recent.length >= 30)
      throw new ConvexError("Hourly memory write limit reached.");
    const id = await ctx.db.insert("mcpOperations", {
      userId,
      connectionId,
      digest,
      status: "pending",
    });
    await ctx.scheduler.runAfter(0, internal.mcpMemory.processOperation, {
      operationId: id,
      userId,
      content,
      attempt: 0,
    });
    await ctx.scheduler.runAfter(65 * minute, internal.mcpMemory.finish, {
      operationId: id,
      status: "unknown",
    });
    return { operationId: id, status: "pending" };
  },
});

export const status = internalQuery({
  args: { userId, connectionId: v.string(), operationId: v.string() },
  handler: async (ctx, { userId, connectionId, operationId }) => {
    await requireOwner(ctx, userId);
    const id = ctx.db.normalizeId("mcpOperations", operationId);
    const row = id && (await ctx.db.get(id));
    if (!row || row.userId !== userId || row.connectionId !== connectionId)
      throw new ConvexError("Operation not found");
    return { operationId, status: row.status };
  },
});

export const finish = internalMutation({
  args: {
    operationId,
    status: v.union(
      v.literal("completed"),
      v.literal("failed"),
      v.literal("unknown"),
    ),
  },
  handler: async (ctx, { operationId, status }) => {
    const row = await ctx.db.get(operationId);
    if (row?.status === "pending") await ctx.db.patch(operationId, { status });
  },
});

// Cortex consumes the result on a successful poll. Never resubmit an uncertain write.
export const processOperation = internalAction({
  args: {
    operationId,
    userId,
    content: v.optional(v.string()),
    attempt: v.number(),
  },
  handler: async (ctx, { operationId, userId, content, attempt }) => {
    const jobId = "mcp_" + operationId;
    const timestamp = Date.now();
    const finish = (status: "completed" | "failed" | "unknown") =>
      ctx.runMutation(internal.mcpMemory.finish, { operationId, status });
    try {
      const result = content
        ? await cortexRequest("/ingest", {
            jobId,
            userId,
            sessionId: jobId,
            messages: [{ role: "user", content, timestamp }],
            metadata: {
              sessionStartedAt: timestamp,
              sessionEndedAt: timestamp,
              messageCount: 1,
            },
          })
        : await cortexRequest(
            "/ingest/status/" + jobId + "?version=" + HYDRATION_VERSION,
          );
      if (result.status === "completed") {
        await updateCache(ctx, userId, result);
        await finish("completed");
        return;
      }
      if (result.status === "failed" || result.status === "skipped") {
        await finish("failed");
        return;
      }
    } catch {
      // A lost HTTP response does not tell us whether the graph was updated.
    }
    if (attempt >= 60) {
      await finish("unknown");
      return;
    }
    await ctx.scheduler.runAfter(
      Math.min(60, 5 * (attempt + 1)) * 1000,
      internal.mcpMemory.processOperation,
      { operationId, userId, attempt: attempt + 1 },
    );
  },
});
