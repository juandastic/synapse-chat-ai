import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { ConnectMemory } from "./ConnectMemory";
import { MemoryConnections } from "../components/settings/MemoryConnections";

const { authorize, revoke } = vi.hoisted(() => ({
  authorize: vi.fn(),
  revoke: vi.fn(),
}));
vi.mock("@clerk/clerk-react", () => ({
  SignedIn: ({ children }: { children: React.ReactNode }) => children,
  SignedOut: () => null,
  SignIn: () => null,
  useUser: () => ({ user: {} }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "es" } }),
}));
vi.mock("convex/react", () => ({
  useAction: () => authorize,
  useMutation: () => revoke,
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) => {
    switch (getFunctionName(ref)) {
      case "mcp:getAuthRequest":
        return {
          clientName: "Test app",
          status: "pending",
          redirectUri: "https://example.com/return",
          scopes: [{ name: "memory:write" }],
        };
      case "mcp:listConnections":
        return [
          {
            id: "grant",
            name: "Test app",
            createdAt: 1,
            scopes: ["memory:read"],
          },
        ];
      case "users:me":
        return { name: "Owner" };
      case "demo:isDemoUserQuery":
        return false;
    }
  },
}));

test("shows the actual return address and requires explicit write acknowledgement", async () => {
  authorize.mockRejectedValueOnce(new Error("expired"));
  render(
    <MemoryRouter initialEntries={["/connect?request=abc"]}>
      <ConnectMemory />
    </MemoryRouter>,
  );
  expect(screen.getByText("https://example.com/return")).toBeInTheDocument();
  const button = screen.getByRole("button", { name: "Autorizar" });
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(button);
  expect(authorize).toHaveBeenCalledWith({ requestId: "abc", approve: true });
  expect(await screen.findByRole("alert")).toBeInTheDocument();
});
test("connections show the endpoint and revoke only the selected connection", async () => {
  revoke.mockResolvedValueOnce(true);
  render(<MemoryConnections />);
  expect(screen.getByText("https://test.convex.site/mcp")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Revocar acceso" }));
  await waitFor(() => expect(revoke).toHaveBeenCalledWith({ id: "grant" }));
});
