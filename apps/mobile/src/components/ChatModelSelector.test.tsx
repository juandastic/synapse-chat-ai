import { fireEvent, render, screen } from "@testing-library/react-native";
import { ChatModelSelector } from "./ChatModelSelector";
import { DEFAULT_CHAT_MODEL } from "@synapse/backend/chatModels";

jest.mock("lucide-react-native", () => ({
  Check: () => null,
  ChevronDown: () => null,
  X: () => null,
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0 }),
}));
jest.mock("../contexts/ThemeContext", () => ({
  useColors: () => ({
    paper: "white",
    ink: "black",
    inkMuted: "gray",
    rule: "gray",
    primary: "blue",
    accentLight: "white",
  }),
}));
const props = {
  modelId: DEFAULT_CHAT_MODEL.id,
  onSelect: jest.fn(),
  hasImages: false,
  capabilitiesLoading: false,
  disabled: false,
};

it("opens model choices, persists a choice and closes the selector", async () => {
  const view = await render(<ChatModelSelector {...props} />);
  expect(screen.getByText("Gemini 4 Hydrogen")).toBeTruthy();
  expect(props.onSelect).not.toHaveBeenCalled();
  expect(screen.queryByRole("radio", { name: /Kimi/ })).toBeNull();
  await fireEvent.press(
    screen.getByRole("button", { name: "chatInput.chooseModel" }),
  );
  const hydrogen = screen.getByRole("radio", { name: /Gemini 4 Hydrogen/ });
  expect(hydrogen.props.accessibilityState.checked).toBe(true);
  expect(screen.queryByRole("radio", { name: /Gemini 4 Argon/ })).toBeNull();
  expect(screen.queryByRole("radio", { name: /Gemini 3.1 Pro/ })).toBeNull();
  await fireEvent.press(screen.getByRole("radio", { name: /Kimi/ }));
  expect(props.onSelect).toHaveBeenCalledWith("moonshotai/kimi-k2.6");
  expect(screen.queryByRole("radio", { name: /Kimi/ })).toBeNull();
  await view.rerender(
    <ChatModelSelector {...props} modelId="moonshotai/kimi-k2.6" />,
  );
  await fireEvent.press(
    screen.getByRole("button", { name: "chatInput.chooseModel" }),
  );
  await fireEvent.press(
    screen.getByRole("radio", { name: /Gemini 4 Hydrogen/ }),
  );
  expect(props.onSelect).toHaveBeenCalledWith("gemini-4-hydrogen");
  expect(screen.queryByRole("radio", { name: /Gemini 4 Hydrogen/ })).toBeNull();
});

it("cannot open while disabled and closes an open sheet when generation starts", async () => {
  const view = await render(<ChatModelSelector {...props} disabled />);
  await fireEvent.press(
    screen.getByRole("button", { name: "chatInput.chooseModel" }),
  );
  expect(screen.queryByRole("radio", { name: /Kimi/ })).toBeNull();
  await view.rerender(<ChatModelSelector {...props} />);
  await fireEvent.press(
    screen.getByRole("button", { name: "chatInput.chooseModel" }),
  );
  expect(screen.getByRole("radio", { name: /Kimi/ })).toBeTruthy();
  await view.rerender(<ChatModelSelector {...props} disabled />);
  expect(screen.queryByRole("radio", { name: /Kimi/ })).toBeNull();
  expect(props.onSelect).not.toHaveBeenCalled();
});

it("renders a server-supplied model catalog without requiring a client bundle update", async () => {
  const onSelect = jest.fn();
  const dynamicModels = [
    {
      id: "gemini-5-next",
      name: "Gemini 5 Next",
      provider: "vertex" as const,
      reasoning: "medium",
      images: true,
    },
    {
      id: "openai/gpt-next",
      name: "GPT Next",
      provider: "openrouter" as const,
      reasoning: "medium",
      images: true,
    },
  ];
  await render(
    <ChatModelSelector
      {...props}
      modelId="gemini-5-next"
      models={dynamicModels}
      selectedModel={dynamicModels[0]}
      onSelect={onSelect}
    />,
  );
  expect(screen.getByText("Gemini 5 Next")).toBeTruthy();
  await fireEvent.press(
    screen.getByRole("button", { name: "chatInput.chooseModel" }),
  );
  expect(
    screen.getByRole("radio", { name: /Gemini 5 Next/ }).props
      .accessibilityState.checked,
  ).toBe(true);
  await fireEvent.press(screen.getByRole("radio", { name: /GPT Next/ }));
  expect(onSelect).toHaveBeenCalledWith("openai/gpt-next");
});
