import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Doc } from "@synapse/backend/dataModel";
import { MessageItem } from "./MessageItem";

const mocks = vi.hoisted(() => ({
  setFeedback: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useMutation: () => mocks.setFeedback,
  useQuery: () => null,
}));

vi.mock("sonner", () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}));

vi.mock("posthog-js", () => ({
  default: { capture: vi.fn() },
}));

vi.mock("streamdown", () => ({
  Streamdown: ({ children }: { children: string }) => <div>{children}</div>,
  defaultRehypePlugins: { raw: () => {} },
}));

vi.mock("@/contexts/useChatContext", () => ({
  useChatContext: () => ({
    isGenerating: false,
    startStreaming: vi.fn(),
  }),
}));

vi.mock("@/hooks/useStreamResponse", () => ({
  useStreamResponse: () => vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { returnObjects?: boolean }) => {
      if (opts?.returnObjects && key === "feedback.tags") {
        return ["Tono inadecuado", "Muy largo o genérico"];
      }
      return key;
    },
    i18n: { language: "es" },
  }),
}));

function makeMessage(
  overrides: Partial<Doc<"messages">> = {},
): Doc<"messages"> {
  return {
    _id: "msg-1" as Doc<"messages">["_id"],
    _creationTime: Date.now(),
    threadId: "thread-1" as Doc<"messages">["threadId"],
    sessionId: "session-1" as Doc<"messages">["sessionId"],
    role: "assistant",
    content: "Respuesta de prueba",
    type: "text",
    completedAt: Date.now(),
    ...overrides,
  };
}

describe("MessageFeedback (web)", () => {
  beforeEach(() => {
    mocks.setFeedback.mockReset().mockResolvedValue({ rating: "down" });
    mocks.toastSuccess.mockReset();
    mocks.toastError.mockReset();
  });

  it("saves thumbs down immediately and submits optional tags and note", async () => {
    const user = userEvent.setup();
    render(<MessageItem message={makeMessage()} isLast />);

    await user.click(
      screen.getByRole("button", { name: "feedback.thumbsDown" }),
    );

    expect(mocks.setFeedback).toHaveBeenCalledWith({
      messageId: "msg-1",
      rating: "down",
      surface: "web",
    });

    // Optional detail panel opens immediately
    await user.click(screen.getByRole("button", { name: "Tono inadecuado" }));
    await user.type(
      screen.getByPlaceholderText("feedback.placeholder"),
      "Sonó muy robótico",
    );
    await user.click(screen.getByRole("button", { name: "feedback.save" }));

    await waitFor(() => {
      expect(mocks.setFeedback).toHaveBeenLastCalledWith({
        messageId: "msg-1",
        rating: "down",
        tags: ["Tono inadecuado"],
        note: "Sonó muy robótico",
        surface: "web",
      });
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith("feedback.savedToast");
    expect(
      screen.queryByPlaceholderText("feedback.placeholder"),
    ).not.toBeInTheDocument();
  });

  it("toggles thumbs up and clears when clicked again", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<MessageItem message={makeMessage()} isLast />);

    await user.click(screen.getByRole("button", { name: "feedback.thumbsUp" }));
    expect(mocks.setFeedback).toHaveBeenCalledWith({
      messageId: "msg-1",
      rating: "up",
      surface: "web",
    });

    rerender(
      <MessageItem
        message={makeMessage({
          feedback: { rating: "up", updatedAt: Date.now() },
        })}
        isLast
      />,
    );

    await user.click(
      screen.getByRole("button", { name: "feedback.removeFeedback" }),
    );
    expect(mocks.setFeedback).toHaveBeenLastCalledWith({
      messageId: "msg-1",
      rating: null,
      surface: "web",
    });
  });

  it("hides feedback controls for user, streaming, and error messages", () => {
    const { rerender } = render(
      <MessageItem message={makeMessage({ role: "user" })} />,
    );
    expect(
      screen.queryByRole("button", { name: "feedback.thumbsUp" }),
    ).not.toBeInTheDocument();

    rerender(
      <MessageItem
        message={makeMessage({ completedAt: undefined })}
        isStreaming
      />,
    );
    expect(
      screen.queryByRole("button", { name: "feedback.thumbsUp" }),
    ).not.toBeInTheDocument();

    rerender(<MessageItem message={makeMessage({ type: "error" })} />);
    expect(
      screen.queryByRole("button", { name: "feedback.thumbsUp" }),
    ).not.toBeInTheDocument();
  });
});
