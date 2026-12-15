import { expect, it, vi } from "vitest";
import { api, internal, chatFixture } from "./helpers";
import { ingestMessages } from "../ingestImages";
import { r2 } from "../convex/r2";

const pdfFor = (owner: string) => ({
  name: "private.pdf",
  key: `pdf/${owner}/00000000-0000-4000-8000-000000000000.pdf`,
});

it("signs the PDF only for its question and retry, never for the next question or ingestion", async () => {
  const f = await chatFixture();
  const pdf = pdfFor(f.userId);
  const sign = vi
    .spyOn(r2, "getUrl")
    .mockResolvedValue("https://storage.invalid/secret");
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response("%PDF-", {
          status: 206,
          headers: { "content-range": "bytes 0-4/200" },
        }),
    ),
  );
  const turn = await f.owner.mutation(api.messages.send, {
    threadId: f.threadId,
    content: "total?",
    pdf,
  });
  const prepare = (assistantMessageId: typeof turn.assistantMessageId) =>
    f.t.action(internal.chat.prepareContext, {
      sessionId: turn.sessionId,
      assistantMessageId,
    });
  const first = await prepare(turn.assistantMessageId);
  expect(first.apiMessages[0].content).toEqual([
    {
      type: "file",
      file: {
        filename: "document.pdf",
        file_data: "https://storage.invalid/secret",
      },
    },
    { type: "text", text: "total?" },
  ]);
  await f.finish(turn.assistantMessageId);
  const next = await f.send("new question");
  expect(
    JSON.stringify((await prepare(next.assistantMessageId)).apiMessages),
  ).not.toContain("secret");
  expect(sign).toHaveBeenCalledTimes(1);
  await f.finish(next.assistantMessageId);
  const retry = await f.owner.mutation(api.messages.resend, {
    userMessageId: turn.userMessageId,
  });
  expect((await prepare(retry.assistantMessageId)).apiMessages).toEqual(
    first.apiMessages,
  );
  const history = await f.t.query(internal.messages.getBySession, {
    sessionId: turn.sessionId,
  });
  const ingested = await ingestMessages(
    history,
    { _id: turn.sessionId, threadId: f.threadId, userId: f.userId },
    f.userId,
    sign,
  );
  expect(JSON.stringify(ingested)).not.toContain("pdf");
  expect(sign).toHaveBeenCalledTimes(2);
});

it("blocks cross-user PDFs and prevents using image APIs to sign their keys", async () => {
  const f = await chatFixture();
  const pdf = pdfFor("someoneelse");
  await expect(
    f.owner.mutation(api.messages.send, {
      threadId: f.threadId,
      content: "hi",
      pdf,
    }),
  ).rejects.toThrow(/Invalid PDF/);
  await expect(f.send("hi", [pdf.key])).rejects.toThrow(/Invalid image/);
  await expect(
    f.owner.query(api.messages.getImageUrl, { key: pdf.key }),
  ).rejects.toThrow(/Invalid image/);
});

it("rejects incompatible blind assignments before storing the turn", async () => {
  const f = await chatFixture({ chatModel: "qwen/qwen3.8-27b" });
  expect(
    (
      await f.owner.query(api.messages.getModelCapabilities, {
        threadId: f.threadId,
      })
    ).acceptsPdf,
  ).toBe(false);
  await expect(
    f.owner.mutation(api.messages.send, {
      threadId: f.threadId,
      content: "hi",
      pdf: pdfFor(f.userId),
    }),
  ).rejects.toThrow(/supports PDF/);
  expect(
    await f.owner.query(api.messages.list, { threadId: f.threadId }),
  ).toEqual([]);
});

it("retains the user role after a PDF-only turn without leaking any attachment information", async () => {
  const f = await chatFixture();
  const first = await f.owner.mutation(api.messages.send, {
    threadId: f.threadId,
    content: "",
    pdf: pdfFor(f.userId),
  });
  await f.finish(first.assistantMessageId);
  const { assistantMessageId, sessionId } = await f.send("next");
  const { apiMessages } = await f.t.action(internal.chat.prepareContext, {
    sessionId,
    assistantMessageId,
  });
  expect(apiMessages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  expect(apiMessages[0].content).toMatch(/no longer available/);
  expect(JSON.stringify(apiMessages)).not.toContain("private.pdf");
});

it.each([
  ["%PDF-", 10485761],
  ["image", 200],
])(
  "rejects invalid stored content (%s, %d bytes) before provider inference",
  async (header, size) => {
    const f = await chatFixture();
    vi.spyOn(r2, "getUrl").mockResolvedValue("https://storage.invalid/secret");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(header, {
            status: 206,
            headers: { "content-range": `bytes 0-4/${size}` },
          }),
      ),
    );
    const { sessionId, assistantMessageId } = await f.owner.mutation(
      api.messages.send,
      { threadId: f.threadId, content: "", pdf: pdfFor(f.userId) },
    );
    await expect(
      f.t.action(internal.chat.prepareContext, {
        sessionId,
        assistantMessageId,
      }),
    ).rejects.toThrow(/Invalid or oversized PDF/);
  },
);
