import { render, screen, fireEvent, waitFor } from "@testing-library/react-native";
import FeedbackScreen from "./feedback";
import { ApiError } from "@/api/errors";

const mockBack = jest.fn();
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ back: mockBack }),
}));
const mockApiRequest = jest.fn();
jest.mock("@/api", () => ({ apiRequest: (...a: unknown[]) => mockApiRequest(...a) }));
jest.mock("@/lib/appVersion", () => ({ getDisplayVersion: () => "1.2.1 (40)" }));
const mockToast = jest.fn();
jest.mock("@/ui/toast", () => ({ toast: (...a: unknown[]) => mockToast(...a) }));

beforeEach(() => {
  mockBack.mockClear(); mockToast.mockClear();
  mockApiRequest.mockReset().mockResolvedValue({ ok: true });
});

it("feedback sends platform mobile, with the topic, locale and app version", async () => {
  render(<FeedbackScreen />);
  fireEvent.press(screen.getByText("Idea"));
  fireEvent.changeText(screen.getByLabelText("Your feedback"), "  share folders that sync  ");
  fireEvent.press(screen.getByTestId("feedback-send"));
  await waitFor(() => expect(mockApiRequest).toHaveBeenCalledTimes(1));
  expect(mockApiRequest).toHaveBeenCalledWith("/api/feedback", {
    method: "POST",
    body: { topic: "idea", body: "share folders that sync", locale: "en", platform: "mobile", app_version: "1.2.1 (40)" },
  });
  await waitFor(() => expect(mockBack).toHaveBeenCalled());
  expect(mockToast).toHaveBeenCalledWith("Thanks, we got it.");
});

it("works without a topic, and Send waits for some text", async () => {
  render(<FeedbackScreen />);
  fireEvent.press(screen.getByTestId("feedback-send"));
  expect(mockApiRequest).not.toHaveBeenCalled();
  fireEvent.changeText(screen.getByLabelText("Your feedback"), "hi");
  fireEvent.press(screen.getByTestId("feedback-send"));
  await waitFor(() => expect(mockApiRequest).toHaveBeenCalled());
  expect((mockApiRequest.mock.calls[0][1] as { body: Record<string, unknown> }).body.topic).toBeUndefined();
});

it("shows the personal-details hint", () => {
  render(<FeedbackScreen />);
  expect(screen.getByText("Please don't include personal details like passwords or card numbers.")).toBeTruthy();
});

it.each([
  [429, "We've received a lot of feedback from you recently. Please try again later."],
  [503, "Feedback is paused right now. Please try again later."],
  [500, "We couldn't send your feedback. Please try again."],
])("a %i keeps the text and says why", async (status, message) => {
  mockApiRequest.mockRejectedValue(new ApiError("x", status));
  render(<FeedbackScreen />);
  fireEvent.changeText(screen.getByLabelText("Your feedback"), "keep me");
  fireEvent.press(screen.getByTestId("feedback-send"));
  await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
  expect(mockBack).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("keep me")).toBeTruthy();
});
