import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ChangeKindSheet } from "./ChangeKindSheet";
import { apiRequest } from "@/api";

jest.mock("@/api", () => ({ ...jest.requireActual("@/api"), apiRequest: jest.fn() }));
const mockApi = apiRequest as jest.Mock;

function renderSheet(layout?: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } } });
  const onClose = jest.fn();
  render(<QueryClientProvider client={qc}><ChangeKindSheet visible wsId="w1" album={{ id: "alb_1", layout }} onClose={onClose} /></QueryClientProvider>);
  return { onClose };
}

afterEach(async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); });
beforeEach(() => {
  jest.clearAllMocks();
  mockApi.mockResolvedValue({ ok: true, album: { id: "alb_1" } });
});

describe("ChangeKindSheet", () => {
  it("opens on the album's current kind (Gallery when it has none)", () => {
    renderSheet("story");
    expect(screen.getByTestId("kind-story").props.accessibilityState.checked).toBe(true);
    expect(screen.getByText("Change how this album looks")).toBeTruthy();
  });

  it("Save PATCHes only the layout and closes", async () => {
    const { onClose } = renderSheet();
    expect(screen.getByTestId("kind-gallery").props.accessibilityState.checked).toBe(true);
    fireEvent.press(screen.getByTestId("kind-board"));
    fireEvent.press(screen.getByTestId("change-kind-save"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [path, init] = mockApi.mock.calls[0];
    expect(path).toBe("/api/albums/alb_1");
    expect(init).toMatchObject({ method: "PATCH", body: { workspace_id: "w1", layout: "board" } });
    expect(Object.keys(init.body).sort()).toEqual(["layout", "workspace_id"]);
  });

  it("an unchanged pick closes without a request", () => {
    const { onClose } = renderSheet("trip");
    fireEvent.press(screen.getByTestId("change-kind-save"));
    expect(onClose).toHaveBeenCalled();
    expect(mockApi).not.toHaveBeenCalled();
  });

  it("a failed PATCH keeps the sheet open with an error", async () => {
    mockApi.mockRejectedValue(new Error("offline"));
    const { onClose } = renderSheet("trip");
    fireEvent.press(screen.getByTestId("kind-board"));
    fireEvent.press(screen.getByTestId("change-kind-save"));
    expect(await screen.findByTestId("change-kind-error")).toBeTruthy();
    expect(screen.getByText("offline")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});
