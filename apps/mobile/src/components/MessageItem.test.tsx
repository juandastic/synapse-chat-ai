import { StyleSheet } from "react-native";
import { render, screen } from "@testing-library/react-native";
import type { Doc } from "@synapse/backend/dataModel";
import { darkColors, lightColors } from "../constants/colors";
import { useColors } from "../contexts/ThemeContext";
import { MessageItem } from "./MessageItem";

jest.mock("convex/react", () => ({ useMutation: () => jest.fn() }));
jest.mock("lucide-react-native", () => ({ MoreHorizontal: () => null }));
jest.mock("react-native-webview", () => ({ WebView: () => null }));
jest.mock("../lib/analytics", () => ({ captureError: jest.fn() }));
jest.mock("../contexts/ThemeContext", () => ({ useColors: jest.fn() }));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "es" } }),
}));

it.each([
  ["dark", darkColors],
  ["light", lightColors],
] as const)("keeps Markdown quotes readable in %s mode", async (_, colors) => {
  jest.mocked(useColors).mockReturnValue(colors);
  const message = {
    role: "assistant",
    content: "Respuesta\n\n> Una cita",
    _creationTime: Date.now(),
    type: "text",
  } as Doc<"messages">;

  await render(<MessageItem message={message} />);

  const text = screen.getByText("Una cita");
  expect(text).toHaveStyle({ color: colors.ink });

  let quote = text.parent;
  while (quote && !StyleSheet.flatten(quote.props.style)?.borderLeftWidth) {
    quote = quote.parent;
  }
  expect(quote).toHaveStyle({
    backgroundColor: colors.accentLight,
    borderLeftColor: colors.accent,
  });
  expect(StyleSheet.flatten(quote?.props.style).opacity ?? 1).toBe(1);
});
