import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { getFunctionName as mockGetFunctionName } from "convex/server";
import type { Doc, Id } from "@synapse/backend/dataModel";
import * as Haptics from "expo-haptics";
import { ChatInput } from "./ChatInput";

const mockPickPdf = jest.fn();
const mockPdfUpload = jest.fn();
const mockSend = jest.fn();
const mockEdit = jest.fn();
const mockSaveModel = jest.fn();
const mockStream = jest.fn();
const mockStart = jest.fn();
const mockCancel = jest.fn();
const mockClearImages = jest.fn();
const mockRestoreImages = jest.fn();
const mockTranscription = jest.fn();
const mockDeleteRecording = jest.fn();
const mockRecorderOptions = jest.fn();
const mockRecorderState = {
  durationMillis: 0,
  metering: undefined as number | undefined,
};
const mockRecordingBytes = new Uint8Array([1, 2, 3]);
const mockRecordingFile = { exists: true, size: 3 };
let mockRecorderReleased = false;
let mockRecordingStatus: ((status: { hasError: boolean }) => void) | undefined;
const mockRecorder = {
  isRecording: false,
  get uri() {
    if (mockRecorderReleased) throw new Error("SharedObjectNotFoundException");
    return "file:///recording.m4a";
  },
  stop: jest.fn(),
  record: jest.fn(),
  prepareToRecordAsync: jest.fn(),
};
const mockState = {
  editingMessage: null as Doc<"messages"> | null,
  isGenerating: false,
  atLimit: false,
};
jest.mock("@clerk/expo", () => ({
  useAuth: () => ({ getToken: async () => "session-token" }),
}));
jest.mock("expo-audio", () => {
  return {
    AudioModule: {
      requestRecordingPermissionsAsync: async () => ({ granted: true }),
    },
    RecordingPresets: { HIGH_QUALITY: {} },
    setAudioModeAsync: jest.fn().mockResolvedValue(undefined),
    useAudioRecorder: (
      options: unknown,
      callback: typeof mockRecordingStatus,
    ) => {
      mockRecorderOptions(options);
      jest.requireActual<typeof import("react")>("react").useEffect(
        () => () => {
          mockRecorderReleased = true;
          mockRecorder.isRecording = false;
        },
        [],
      );
      mockRecordingStatus = callback;
      return mockRecorder;
    },
    useAudioRecorderState: () => mockRecorderState,
  };
});
jest.mock("expo/fetch", () => ({
  fetch: (...args: unknown[]) => mockTranscription(...args),
}));
jest.mock("expo-file-system", () => ({
  File: class {
    static pickFileAsync(...args: unknown[]): unknown {
      return mockPickPdf(...args);
    }
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    type = "audio/mpeg";
    get exists() {
      return mockRecordingFile.exists;
    }
    get size() {
      return mockRecordingFile.size;
    }
    async bytes() {
      return mockRecordingBytes;
    }
    delete() {
      mockDeleteRecording(this.uri);
    }
  },
}));
jest.mock("convex/react", () => ({
  useMutation: (fn: Parameters<typeof mockGetFunctionName>[0]) => {
    const name = mockGetFunctionName(fn);
    if (name === "r2:generatePdfUploadUrl") return mockPdfUpload;
    return name === "messages:send"
      ? mockSend
      : name === "messages:editLastMessageAndResend"
        ? mockEdit
        : mockSaveModel;
  },
  useQuery: (fn: Parameters<typeof mockGetFunctionName>[0]) => {
    const name = mockGetFunctionName(fn);
    if (name === "users:getChatSettings")
      return { modelSelectorEnabled: false };
    if (name === "messages:getModelCapabilities") return { hasImages: false };
    return { dailyMessages: { used: mockState.atLimit ? 10 : 0, limit: 10 } };
  },
}));
jest.mock("../contexts/useChatContext", () => ({
  useChatContext: () => ({
    ...mockState,
    startStreaming: mockStart,
    cancelEditing: mockCancel,
  }),
}));
jest.mock("../hooks/useStreamResponse", () => ({
  useStreamResponse: () => mockStream,
}));
jest.mock("../hooks/useImagePicker", () => ({
  useImagePicker: () => ({
    images: [],
    clearImages: mockClearImages,
    restoreImages: mockRestoreImages,
    maxImages: 4,
  }),
}));
jest.mock("../hooks/useImageUpload", () => ({
  useImageUpload: () => jest.fn(),
  getImageUploadErrorTelemetry: () => null,
  ImageUploadError: class extends Error {},
}));
jest.mock("posthog-react-native", () => ({ usePostHog: () => null }));
jest.mock("../lib/analytics", () => ({ captureError: jest.fn() }));
jest.mock("lucide-react-native", () => ({
  Mic: () => null,
  Send: () => null,
  FileText: () => null,
  ImagePlus: () => null,
  Pencil: () => null,
  X: () => null,
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0 }),
}));
jest.mock("../contexts/ThemeContext", () => ({
  useTheme: () => ({
    colors: {
      paper: "white",
      ink: "black",
      inkMuted: "gray",
      primary: "blue",
      rule: "gray",
    },
  }),
}));
const threadId = "thread" as Id<"threads">;
const sendButton = () => screen.getByLabelText("chatInput.sendMessage");
beforeEach(() => {
  mockRecorderState.metering = undefined;
  mockRecorderState.durationMillis = 0;
  mockRecorderReleased = false;
  mockRecordingFile.exists = true;
  mockRecordingFile.size = 3;
  mockRecorder.isRecording = false;
  mockRecorder.record.mockImplementation(() => {
    mockRecorder.isRecording = true;
  });
  mockRecorder.stop.mockImplementation(async () => {
    mockRecorder.isRecording = false;
  });
  mockRecorder.prepareToRecordAsync.mockResolvedValue(undefined);
  mockTranscription.mockResolvedValue({
    ok: true,
    json: async () => ({ text: "Mi historia" }),
  });
  mockState.editingMessage = null;
  mockState.isGenerating = false;
  mockState.atLimit = false;
  mockSend.mockResolvedValue({
    assistantMessageId: "assistant",
    sessionId: "session",
  });
  mockEdit.mockResolvedValue({
    assistantMessageId: "assistant",
    sessionId: "session",
  });
  jest.spyOn(console, "error").mockImplementation(() => {});
});

it("keeps long pastes intact and enables sending at 100,000 trimmed characters", async () => {
  await render(<ChatInput threadId={threadId} />);
  const input = screen.getByPlaceholderText("chatInput.placeholder");
  const text = "x".repeat(100_000);
  expect(input.props.maxLength).toBeUndefined();
  await fireEvent.changeText(input, text + "!");
  expect(screen.getByText("chatInput.tooLong")).toBeTruthy();
  expect(sendButton()).toBeDisabled();
  await fireEvent.press(sendButton());
  expect(mockSend).not.toHaveBeenCalled();
  expect(input.props.value).toBe(text + "!");
  await fireEvent.changeText(input, ` ${text} `);
  expect(screen.queryByText("chatInput.tooLong")).toBeNull();
  expect(screen.getByText("chatInput.characterCount")).toBeTruthy();
  await fireEvent.press(sendButton());
  expect(mockSend).toHaveBeenCalledWith({ threadId, content: text });
});

it("sends a trimmed new turn and starts its returned stream", async () => {
  await render(<ChatInput threadId={threadId} />);
  await fireEvent.changeText(
    screen.getByPlaceholderText("chatInput.placeholder"),
    "  Hello  ",
  );
  await fireEvent.press(sendButton());
  expect(mockSend).toHaveBeenCalledWith({ threadId, content: "Hello" });
  expect(mockStart).toHaveBeenCalledWith("assistant");
  expect(mockStream).toHaveBeenCalledWith("assistant", "session");
  expect(mockEdit).not.toHaveBeenCalled();
});

it("restores a failed draft and retries it", async () => {
  mockSend.mockRejectedValueOnce(new Error("Try again"));
  await render(<ChatInput threadId={threadId} />);
  await fireEvent.changeText(
    screen.getByPlaceholderText("chatInput.placeholder"),
    "Keep my draft",
  );
  await fireEvent.press(sendButton());
  expect(screen.getByDisplayValue("Keep my draft")).toBeTruthy();
  expect(screen.getByText("Try again")).toBeTruthy();
  expect(mockStart).not.toHaveBeenCalled();
  await fireEvent.press(sendButton());
  expect(mockStart).toHaveBeenCalledTimes(1);
});

it("still sends and starts streaming when device haptics fail", async () => {
  jest
    .spyOn(Haptics, "impactAsync")
    .mockRejectedValueOnce(new Error("Unavailable"));
  await render(<ChatInput threadId={threadId} />);
  await fireEvent.changeText(
    screen.getByPlaceholderText("chatInput.placeholder"),
    "Hello",
  );
  await fireEvent.press(sendButton());
  expect(mockSend).toHaveBeenCalledWith({ threadId, content: "Hello" });
  expect(mockStart).toHaveBeenCalledWith("assistant");
  expect(mockStream).toHaveBeenCalledWith("assistant", "session");
});

it("editing regenerates the existing message and exits editing only after success", async () => {
  mockState.editingMessage = {
    _id: "user-message",
    content: "Old draft",
    role: "user",
  } as Doc<"messages">;
  mockEdit.mockRejectedValueOnce(new Error("Cannot edit"));
  await render(<ChatInput threadId={threadId} />);
  await fireEvent.changeText(
    screen.getByDisplayValue("Old draft"),
    "  New draft  ",
  );
  await fireEvent.press(sendButton());
  expect(mockCancel).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("  New draft  ")).toBeTruthy();
  await fireEvent.press(sendButton());
  expect(mockEdit).toHaveBeenLastCalledWith({
    messageId: "user-message",
    content: "New draft",
  });
  expect(mockCancel).toHaveBeenCalledTimes(1);
  expect(mockSend).not.toHaveBeenCalled();
});

it("quota exhaustion and active generation disable submission", async () => {
  const view = await render(<ChatInput threadId={threadId} />);
  await fireEvent.changeText(
    screen.getByPlaceholderText("chatInput.placeholder"),
    "Draft",
  );
  mockState.atLimit = true;
  await view.rerender(<ChatInput threadId={threadId} />);
  await fireEvent.press(sendButton());
  expect(mockSend).not.toHaveBeenCalled();
  mockState.atLimit = false;
  mockState.isGenerating = true;
  await view.rerender(<ChatInput threadId={threadId} />);
  await fireEvent.press(sendButton());
  expect(mockSend).not.toHaveBeenCalled();
});

it("appends voice dictation to the existing draft and sends only after review", async () => {
  await render(<ChatInput threadId={threadId} />);
  await fireEvent.changeText(
    screen.getByPlaceholderText("chatInput.placeholder"),
    "Borrador",
  );
  await fireEvent.press(screen.getByLabelText("voice.start"));
  expect(mockRecorder.record).toHaveBeenCalledWith({ forDuration: 300 });
  await fireEvent.press(sendButton());
  expect(mockSend).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText("voice.stop"));
  expect(mockTranscription).toHaveBeenCalledWith(
    expect.stringContaining("/audio/transcribe"),
    expect.objectContaining({
      headers: {
        Authorization: "Bearer session-token",
        "Content-Type": "audio/mp4",
      },
      body: mockRecordingBytes,
    }),
  );
  expect(screen.getByDisplayValue("Borrador\nMi historia")).toBeTruthy();
  expect(mockDeleteRecording).toHaveBeenCalled();
  expect(screen.queryByLabelText("voice.inputLevel")).toBeNull();
  expect(mockSend).not.toHaveBeenCalled();
  await fireEvent.press(sendButton());
  expect(mockSend).toHaveBeenCalledWith({
    threadId,
    content: "Borrador\nMi historia",
  });
});

it("retains a failed native recording for retry without replacing the draft", async () => {
  mockTranscription.mockRejectedValueOnce(new Error("offline"));
  await render(<ChatInput threadId={threadId} />);
  await fireEvent.changeText(
    screen.getByPlaceholderText("chatInput.placeholder"),
    "Borrador",
  );
  await fireEvent.press(screen.getByLabelText("voice.start"));
  await fireEvent.press(screen.getByLabelText("voice.stop"));
  expect(screen.getByDisplayValue("Borrador")).toBeTruthy();
  expect(mockDeleteRecording).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText("voice.retry"));
  expect(screen.getByDisplayValue("Borrador\nMi historia")).toBeTruthy();
  expect(mockRecorder.record).toHaveBeenCalledTimes(1);
  expect(mockDeleteRecording).toHaveBeenCalled();
});

it("discards an empty recording without offering retry or uploading", async () => {
  mockRecordingFile.size = 0;
  await render(<ChatInput threadId={threadId} />);
  await fireEvent.press(screen.getByLabelText("voice.start"));
  await fireEvent.press(screen.getByLabelText("voice.stop"));
  expect(screen.getByText("voice.noSpeech")).toBeTruthy();
  expect(screen.queryByLabelText("voice.retry")).toBeNull();
  expect(mockTranscription).not.toHaveBeenCalled();
  expect(mockDeleteRecording).toHaveBeenCalled();
});

it("deletes a partial recording when the native recorder fails", async () => {
  await render(<ChatInput threadId={threadId} />);
  await fireEvent.press(screen.getByLabelText("voice.start"));
  await act(async () => {
    mockRecordingStatus?.({ hasError: true });
  });
  expect(screen.getByText("voice.recordingFailed")).toBeTruthy();
  expect(mockRecorder.stop).toHaveBeenCalled();
  expect(mockDeleteRecording).toHaveBeenCalled();
  expect(mockTranscription).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("voice.inputLevel")).toBeNull();
});

it("deletes an unfinished recording after Expo releases the native recorder", async () => {
  const view = await render(<ChatInput threadId={threadId} />);
  await fireEvent.press(screen.getByLabelText("voice.start"));
  await view.unmount();
  expect(() => mockRecorder.uri).toThrow("SharedObjectNotFoundException");
  expect(mockDeleteRecording).toHaveBeenCalledWith("file:///recording.m4a");
  expect(mockTranscription).not.toHaveBeenCalled();
});

it("enables native metering and shows input volume without mistaking missing data for silence", async () => {
  const view = await render(<ChatInput threadId={threadId} />);
  expect(mockRecorderOptions).toHaveBeenCalledWith(
    expect.objectContaining({ isMeteringEnabled: true }),
  );
  expect(screen.queryByLabelText("voice.inputLevel")).toBeNull();
  await fireEvent.press(screen.getByLabelText("voice.start"));
  expect(screen.getByText("voice.levelUnavailable")).toBeTruthy();
  mockRecorderState.metering = -160;
  await view.rerender(<ChatInput threadId={threadId} />);
  expect(
    screen.getByRole("progressbar", {
      name: "voice.inputLevel",
      value: { now: 0 },
    }),
  ).toBeTruthy();
  expect(screen.getByText("voice.noSound")).toBeTruthy();
  mockRecorderState.metering = -36;
  await view.rerender(<ChatInput threadId={threadId} />);
  expect(
    screen.getByRole("progressbar", {
      name: "voice.inputLevel",
      value: { now: 50 },
    }),
  ).toBeTruthy();
  expect(screen.getByText("voice.soundDetected")).toBeTruthy();
  mockRecorderState.metering = 0;
  await view.rerender(<ChatInput threadId={threadId} />);
  expect(
    screen.getByRole("progressbar", {
      name: "voice.inputLevel",
      value: { now: 100 },
    }),
  ).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("voice.cancel"));
  expect(screen.queryByLabelText("voice.inputLevel")).toBeNull();
  expect(mockTranscription).not.toHaveBeenCalled();
});

it("uses the installed file picker and sends the PDF with one turn", async () => {
  const bytes = new Uint8Array([37, 80, 68, 70, 45]);
  const file = {
    bytes: async () => bytes,
    name: "budget.pdf",
    size: 200,
    uri: "file:///budget.pdf",
  };
  mockPickPdf
    .mockResolvedValueOnce({ canceled: true })
    .mockResolvedValueOnce({ canceled: false, result: file });
  mockPdfUpload.mockResolvedValue({
    key: "key",
    url: "https://storage.invalid/upload",
  });
  await render(<ChatInput threadId={threadId} />);
  await fireEvent.press(screen.getByLabelText("chatInput.attachPdf"));
  expect(screen.queryByText("budget.pdf")).toBeNull();
  await fireEvent.press(screen.getByLabelText("chatInput.attachPdf"));
  expect(screen.getByText("budget.pdf")).toBeTruthy();
  await fireEvent.press(sendButton());
  expect(mockTranscription).toHaveBeenCalledWith(
    "https://storage.invalid/upload",
    expect.objectContaining({
      method: "PUT",
      body: bytes,
      headers: { "Content-Type": "application/pdf" },
    }),
  );
  expect(mockSend).toHaveBeenCalledWith({
    threadId,
    content: "",
    pdf: { key: "key", name: "budget.pdf" },
  });
  expect(screen.queryByText("budget.pdf")).toBeNull();
});
