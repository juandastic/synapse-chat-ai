type Source = {
  role: "user" | "assistant";
  content: string;
  _creationTime: number;
  sessionId: string;
  threadId: string;
  imageKeys?: string[];
};

// Send bytes only from stored messages. Never persist signed URLs or pass
// download targets to the ingestion service. A missing object must not lose text.
export async function ingestMessages(
  messages: Source[],
  session: { _id: string; threadId: string; userId: string },
  owner: string,
  sign: (key: string) => Promise<string>,
) {
  if (
    session.userId !== owner ||
    messages.some(
      (m) => m.sessionId !== session._id || m.threadId !== session.threadId,
    )
  )
    throw new Error("Inconsistent ingestion scope");
  let remaining = 12 * 1024 * 1024;
  const result = [];
  for (const m of messages) {
    const images: string[] = [];
    for (const key of m.role === "user" ? (m.imageKeys ?? []) : []) {
      try {
        if (!remaining) break;
        const res = await fetch(await sign(key), {
          redirect: "error",
          signal: AbortSignal.timeout(20000),
        });
        const length = Number(res.headers.get("content-length"));
        if (
          !res.ok ||
          !Number.isSafeInteger(length) ||
          length <= 0 ||
          length > remaining ||
          !/^image\/(png|jpeg|webp|heic|heif)$/i.test(
            (res.headers.get("content-type") ?? "").split(";")[0].trim(),
          )
        ) {
          await res.body?.cancel();
          console.warn("[ingest] Unavailable, oversized or unsupported image");
          continue;
        }
        const bytes = Buffer.from(await res.arrayBuffer());
        if (bytes.length !== length) continue;
        remaining -= bytes.length;
        images.push(bytes.toString("base64"));
      } catch {
        console.warn("[ingest] Attachment unavailable");
      }
    }
    result.push({
      role: m.role,
      content: m.content,
      timestamp: Math.floor(m._creationTime),
      ...(images.length ? { images } : {}),
    });
  }
  return result;
}
