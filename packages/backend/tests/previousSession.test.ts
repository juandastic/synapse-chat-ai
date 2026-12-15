import { expect, it, vi } from "vitest";
import { api, internal, chatFixture } from "./helpers";

const hour = 3600000;
async function setup(gap = 5) {
  const f = await chatFixture();
  const first = await f.send("Outside window");
  await f.finish(first.assistantMessageId, "Also outside");
  const second = await f.send("Early", ["private.png"]);
  await f.finish(second.assistantMessageId, "First reply");
  const last = await f.send("Latest");
  await f.finish(last.assistantMessageId, "Last reply?");
  vi.setSystemTime(Date.now() + gap * hour);
  const turn = await f.send("Current");
  const read = () =>
    f.t.query(internal.sessions.previousExchanges, {
      sessionId: turn.sessionId,
    });
  return { ...f, first, second, last, turn, read };
}

it("keeps the last two complete exchanges separate from active history and R2", async () => {
  const f = await setup();
  const previous = await f.read();
  expect(previous).toEqual({
    session_id: f.first.sessionId,
    pending_ingest: true,
    exchanges: [
      { at_ms: expect.any(Number), user: "Early", assistant: "First reply" },
      { at_ms: expect.any(Number), user: "Latest", assistant: "Last reply?" },
    ],
  });
  await f.finish(f.turn.assistantMessageId, "Current reply");
  const next = await f.send("More");
  const context = await f.t.action(internal.chat.prepareContext, {
    sessionId: next.sessionId,
    assistantMessageId: next.assistantMessageId,
  });
  expect(context.previousSession).toEqual(previous);
  expect(context.apiMessages.map((m) => m.content)).toEqual([
    "Current",
    "Current reply",
    "More",
  ]);
  vi.setSystemTime(Date.now() + 50 * hour);
  expect(await f.read()).toEqual(previous);
  expect(
    await f.t.query(internal.sessions.previousExchanges, {
      sessionId: f.first.sessionId,
    }),
  ).toBeNull();
});
it("also works after manual consolidation", async () => {
  const f = await chatFixture();
  const before = await f.send();
  await f.finish(before.assistantMessageId);
  await f.owner.mutation(api.sessions.forceClose, { threadId: f.threadId });
  vi.setSystemTime(Date.now() + 5000);
  const after = await f.send();
  expect(
    (
      await f.t.query(internal.sessions.previousExchanges, {
        sessionId: after.sessionId,
      })
    )?.exchanges,
  ).toHaveLength(1);
});
it("excludes stale sessions", async () => {
  expect(await (await setup(49)).read()).toBeNull();
});
it("immediately respects correction jobs", async () => {
  const f = await setup();
  await f.t.mutation(internal.cortexJobs.enqueueCorrection, {
    userId: f.userId,
    correctionText: "Changed",
  });
  expect(await f.read()).toBeNull();
});
it.each([
  "deleted",
  "failed",
  "foreign",
  "owner",
  "persona",
  "imageOnly",
] as const)("rejects %s history", async (reason) => {
  const f = await setup();
  await f.t.run(async (ctx) => {
    const id = f.last.assistantMessageId;
    if (reason === "deleted") await ctx.db.delete(id);
    if (reason === "failed") await ctx.db.patch(id, { type: "error" });
    if (reason === "imageOnly")
      await ctx.db.patch(f.last.userMessageId, {
        content: "",
        imageKeys: ["private.png"],
      });
    if (reason === "foreign") {
      const threadId = await ctx.db.insert("threads", {
        userId: f.userId,
        personaId: f.personaId,
        title: "second",
        lastMessageAt: Date.now(),
      });
      await ctx.db.patch(id, { threadId });
    }
    if (reason === "owner") {
      const userId = await ctx.db.insert("users", {
        name: "Other",
        tokenIdentifier: "other",
      });
      await ctx.db.patch(f.first.sessionId, { userId });
    }
    if (reason === "persona") {
      const session = (await ctx.db.get(f.first.sessionId))!;
      await ctx.db.patch(session._id, {
        promptSnapshot: { ...session.promptSnapshot!, personaPrompt: "Other" },
      });
    }
  });
  expect(await f.read()).toBeNull();
});
