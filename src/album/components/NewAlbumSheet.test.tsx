import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NewAlbumSheet } from "./NewAlbumSheet";
import { createAlbum } from "../api";
import { toast } from "@/ui/toast";

jest.mock("../api", () => ({ ...jest.requireActual("../api"), createAlbum: jest.fn() }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
const mockCreate = createAlbum as jest.Mock;

function renderSheet(props: Partial<React.ComponentProps<typeof NewAlbumSheet>> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } } });
  const onClose = jest.fn();
  const onCreated = jest.fn();
  render(<QueryClientProvider client={qc}><NewAlbumSheet visible wsId="w1" onClose={onClose} onCreated={onCreated} {...props} /></QueryClientProvider>);
  return { onClose, onCreated };
}

afterEach(async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); });
beforeEach(() => {
  jest.clearAllMocks();
  mockCreate.mockResolvedValue({ id: "alb_9", title: "x", layout: "gallery" });
});

describe("NewAlbumSheet", () => {
  it("opens on Gallery", () => {
    renderSheet();
    expect(screen.getByTestId("kind-gallery").props.accessibilityState.checked).toBe(true);
    expect(screen.getByText("Create gallery")).toBeTruthy();
    expect(screen.getByPlaceholderText("Family 2026")).toBeTruthy();
  });

  it("picking Trip changes the button and the placeholder, and Create sends layout trip", async () => {
    const { onCreated, onClose } = renderSheet();
    fireEvent.press(screen.getByTestId("kind-trip"));
    expect(screen.getByText("Create trip")).toBeTruthy();
    expect(screen.getByPlaceholderText("Aegean road trip")).toBeTruthy();
    fireEvent.changeText(screen.getByTestId("new-album-name"), "  Kaş  ");
    fireEvent.press(screen.getByTestId("new-album-create"));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(mockCreate).toHaveBeenCalledWith("w1", expect.objectContaining({ title: "Kaş", layout: "trip" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("a name and Create with the kind untouched sends gallery", async () => {
    const { onCreated } = renderSheet();
    fireEvent.changeText(screen.getByTestId("new-album-name"), "Family");
    fireEvent.press(screen.getByTestId("new-album-create"));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(mockCreate).toHaveBeenCalledWith("w1", expect.objectContaining({ title: "Family", layout: "gallery" }));
  });

  it("does not create without a name", () => {
    renderSheet();
    fireEvent.press(screen.getByTestId("new-album-create"));
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("a failed create keeps the sheet open with a toast", async () => {
    mockCreate.mockRejectedValue(new Error("nope"));
    const { onClose, onCreated } = renderSheet();
    fireEvent.changeText(screen.getByTestId("new-album-name"), "Family");
    fireEvent.press(screen.getByTestId("new-album-create"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("nope", "error"));
    expect(onClose).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });
});
