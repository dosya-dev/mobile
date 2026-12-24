import { render, screen, fireEvent, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mockApiRequest = jest.fn();
jest.mock("@/api", () => ({ apiRequest: (...a: unknown[]) => mockApiRequest(...a) }));
const mockUseMe = jest.fn();
jest.mock("@/profile/hooks", () => ({ useMe: () => mockUseMe(), ME_KEY: ["me"] }));
const apiRequest = mockApiRequest;
const useMe = mockUseMe;

import { HeardFrom, HEARD_FROM } from "./HeardFrom";

// An explicit gcTime on both caches, or the GC timers hold the jest worker open
// (src/lib/queryClientLeakGuard.test.ts).
const makeClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });

function renderCard() {
  const qc = makeClient();
  return render(<QueryClientProvider client={qc}><HeardFrom /></QueryClientProvider>);
}

// The answers sit in a sheet the select row opens.
function choose(id: string) {
  fireEvent.press(screen.getByTestId("heard-from-select"));
  fireEvent.press(screen.getByTestId(`heard-from-${id}`));
}

beforeEach(() => {
  apiRequest.mockReset();
  useMe.mockReturnValue({ data: { heard_from_answered: false } });
});

describe("HeardFrom", () => {
  it("asks with a select row showing Choose one, and every answer in its sheet", () => {
    renderCard();
    expect(screen.getAllByText("Where did you hear about dosya?").length).toBeGreaterThan(0);
    expect(screen.getByText("Choose one")).toBeTruthy();
    fireEvent.press(screen.getByTestId("heard-from-select"));
    for (const id of HEARD_FROM) {
      expect(screen.getByTestId(`heard-from-${id}`).props.accessibilityState).toEqual({ selected: false });
    }
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it("is not shown once answered on any app, nor before /api/me answers", () => {
    useMe.mockReturnValue({ data: { heard_from_answered: true } });
    expect(renderCard().queryByTestId("heard-from")).toBeNull();
    useMe.mockReturnValue({ data: undefined });
    expect(renderCard().queryByTestId("heard-from")).toBeNull();
  });

  it("saves on one tap and replaces the answer on another", async () => {
    apiRequest.mockResolvedValue({ ok: true });
    renderCard();
    choose("youtube");
    choose("friend");
    await waitFor(() => expect(screen.getByTestId("heard-from-thanks")).toBeTruthy());
    expect(apiRequest.mock.calls).toEqual([
      ["/api/onboarding", { method: "PATCH", body: { heard_from: "youtube" } }],
      ["/api/onboarding", { method: "PATCH", body: { heard_from: "friend" } }],
    ]);
    expect(screen.getByText("Friend or colleague")).toBeTruthy();
    fireEvent.press(screen.getByTestId("heard-from-select"));
    expect(screen.getByTestId("heard-from-friend").props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByTestId("heard-from-youtube").props.accessibilityState).toEqual({ selected: false });
  });

  it("stays on screen after answering, even when /api/me then says answered", async () => {
    apiRequest.mockResolvedValue({ ok: true });
    const view = renderCard();
    choose("ad");
    useMe.mockReturnValue({ data: { heard_from_answered: true } });
    view.rerender(<QueryClientProvider client={makeClient()}><HeardFrom /></QueryClientProvider>);
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(screen.queryByTestId("heard-from")).toBeTruthy();
  });

  it("opens a text box for Other and saves the trimmed text", async () => {
    apiRequest.mockResolvedValue({ ok: true });
    renderCard();
    expect(screen.queryByTestId("heard-from-detail")).toBeNull();
    choose("other");
    fireEvent.changeText(screen.getByTestId("heard-from-detail"), "  a podcast ");
    fireEvent.press(screen.getByTestId("heard-from-save"));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
    expect(apiRequest.mock.calls[1]).toEqual(["/api/onboarding", { method: "PATCH", body: { heard_from: "other", heard_from_detail: "a podcast" } }]);
  });

  it("says nothing when the save fails", async () => {
    apiRequest.mockRejectedValue(new Error("offline"));
    renderCard();
    choose("search");
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(screen.queryByTestId("heard-from-thanks")).toBeNull();
  });

  it("takes Other without a text: the box is optional", async () => {
    apiRequest.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ ok: true });
    renderCard();
    choose("other");
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(1));
    fireEvent.press(screen.getByTestId("heard-from-save"));
    await waitFor(() => expect(screen.getByTestId("heard-from-thanks")).toBeTruthy());
    expect(apiRequest.mock.calls[1]).toEqual(["/api/onboarding", { method: "PATCH", body: { heard_from: "other" } }]);
  });
});
