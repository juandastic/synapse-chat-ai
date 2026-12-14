import { Alert, DeviceEventEmitter, Platform } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import type { Doc } from "@synapse/backend/dataModel";
import { FeedbackSheet } from "./FeedbackSheet";
import { MessageItem } from "./MessageItem";

const mockSetFeedback = jest.fn();

jest.mock("convex/react", () => ({
  useMutation: () => mockSetFeedback,
}));

jest.mock("react-native-markdown-display", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("react-native-webview", () => ({
  WebView: () => null,
}));

jest.mock("lucide-react-native", () => ({
  MoreHorizontal: () => null,
  ThumbsUp: () => null,
  ThumbsDown: () => null,
}));

jest.mock("../lib/haptics", () => ({
  impactFeedback: jest.fn(),
  successFeedback: jest.fn(),
}));

jest.mock("../lib/analytics", () => ({
  captureError: jest.fn(),
}));

jest.mock("../contexts/ThemeContext", () => ({
  useColors: () => ({
    paper: "#f5f0e8",
    ink: "#2c2418",
    inkMuted: "#6b5e4f",
    accent: "#8b5e3c",
    accentLight: "rgba(139, 94, 60, 0.08)",
    rule: "rgba(44, 36, 24, 0.1)",
    white: "#ffffff",
    error: "#c0392b",
    errorLight: "rgba(192, 57, 43, 0.08)",
    card: "#faf7f2",
    primary: "#8b5e3c",
    primaryForeground: "#faf7f2",
    amber: "#d97706",
  }),
}));

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { returnObjects?: boolean }) => {
      if (opts?.returnObjects && key === "feedback.tags") {
        return ["Tono inadecuado", "Olvidó contexto"];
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
    _id: "msg-mobile-1" as Doc<"messages">["_id"],
    _creationTime: Date.now(),
    threadId: "thread-1" as Doc<"messages">["threadId"],
    sessionId: "session-1" as Doc<"messages">["sessionId"],
    role: "assistant",
    content: "Respuesta en móvil",
    type: "text",
    completedAt: Date.now(),
    ...overrides,
  };
}

beforeEach(() => {
  mockSetFeedback.mockReset().mockResolvedValue({ rating: "down" });
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
});

it("saves thumbs down immediately and opens the feedback sheet callback", async () => {
  const onFeedbackSheetPress = jest.fn();
  const message = makeMessage();

  await render(
    <MessageItem
      message={message}
      onFeedbackSheetPress={onFeedbackSheetPress}
    />,
  );

  await fireEvent.press(screen.getByLabelText("feedback.thumbsDown"));

  await waitFor(() => {
    expect(mockSetFeedback).toHaveBeenCalledWith({
      messageId: "msg-mobile-1",
      rating: "down",
      surface: "mobile",
    });
    expect(onFeedbackSheetPress).toHaveBeenCalledWith(message);
  });
});

it("submits optional tags and note from FeedbackSheet", async () => {
  const onClose = jest.fn();
  const message = makeMessage({
    feedback: { rating: "down", updatedAt: Date.now() },
  });

  await render(<FeedbackSheet message={message} onClose={onClose} />);

  await fireEvent.press(screen.getByText("Olvidó contexto"));
  await fireEvent.changeText(
    screen.getByPlaceholderText("feedback.placeholder"),
    "No recordó lo de mi hermana",
  );
  await fireEvent.press(screen.getByText("feedback.save"));

  await waitFor(() => {
    expect(mockSetFeedback).toHaveBeenCalledWith({
      messageId: "msg-mobile-1",
      rating: "down",
      tags: ["Olvidó contexto"],
      note: "No recordó lo de mi hermana",
      surface: "mobile",
    });
    expect(onClose).toHaveBeenCalled();
  });
});

it("reserves only the Android keyboard overlap and keeps the draft through resize and dismissal", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  await render(<FeedbackSheet message={makeMessage()} onClose={jest.fn()} />);
  const viewport = screen.getByTestId("feedback-viewport");
  const input = screen.getByPlaceholderText("feedback.placeholder");
  const layout = (height: number) =>
    fireEvent(viewport, "layout", {
      persist: jest.fn(),
      nativeEvent: { layout: { x: 0, y: 0, width: 360, height } },
    });

  await layout(800);
  await fireEvent(input, "focus");
  await fireEvent.changeText(input, "Mi comentario");
  await act(() => {
    DeviceEventEmitter.emit("keyboardDidShow", {
      endCoordinates: { screenY: 500, height: 300, width: 360, screenX: 0 },
    });
  });
  expect(viewport).toHaveStyle({
    paddingBottom: 300,
    justifyContent: "flex-end",
  });

  // Some Android windows also resize natively when the keyboard appears.
  await layout(500);
  expect(viewport).toHaveStyle({ paddingBottom: 0 });
  await act(() => {
    DeviceEventEmitter.emit("keyboardDidHide");
  });
  await layout(800);
  expect(viewport).toHaveStyle({ paddingBottom: 0 });
  expect(screen.getByDisplayValue("Mi comentario")).toBeOnTheScreen();
});

it("hides thumbs on user, streaming, and error messages", async () => {
  const { rerender } = await render(
    <MessageItem message={makeMessage({ role: "user" })} />,
  );
  expect(screen.queryByLabelText("feedback.thumbsUp")).toBeNull();

  await rerender(
    <MessageItem
      message={makeMessage({ completedAt: undefined })}
      isStreaming
    />,
  );
  expect(screen.queryByLabelText("feedback.thumbsUp")).toBeNull();

  await rerender(<MessageItem message={makeMessage({ type: "error" })} />);
  expect(screen.queryByLabelText("feedback.thumbsUp")).toBeNull();
});
