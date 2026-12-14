import { afterEach, expect, it, vi } from "vitest";
import { ingestMessages } from "../ingestImages";
const session = { userId: "u", threadId: "t", _id: "s" };
const msg = {
  sessionId: "s",
  threadId: "t",
  role: "user" as const,
  content: "original",
  imageKeys: ["a"],
  _creationTime: 2,
};
afterEach(() => {
  vi.unstubAllGlobals();
});
it.each(["image/png", "image/heic", "image/heif; charset=binary"])(
  "forwards only user attachments without URLs %s",
  async (mime) => {
    const sign = vi.fn(async () => "https://storage.invalid/private");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("abc", {
            headers: { "Content-Length": "3", "Content-Type": mime },
          }),
      ),
    );
    const result = await ingestMessages(
      [msg, { ...msg, role: "assistant" }],
      session,
      "u",
      sign,
    );
    expect(sign).toHaveBeenCalledTimes(1);
    expect(result).toEqual([
      { role: "user", timestamp: 2, content: "original", images: ["YWJj"] },
      { role: "assistant", timestamp: 2, content: "original" },
    ]);
  },
);
it("rejects mixed ownership before signing", async () => {
  const sign = vi.fn();
  await expect(ingestMessages([msg], session, "wrong", sign)).rejects.toThrow();
  await expect(
    ingestMessages([msg, { ...msg, sessionId: "other" }], session, "u", sign),
  ).rejects.toThrow();
  expect(sign).not.toHaveBeenCalled();
});
it("retains text when an image is missing", async () => {
  const result = await ingestMessages([msg], session, "u", async () => {
    throw Error();
  });
  expect(result[0]).toEqual({
    role: "user",
    content: "original",
    timestamp: 2,
  });
});
