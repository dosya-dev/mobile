import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { RatingCard } from "./parts";

jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});

type Props = Partial<Parameters<typeof RatingCard>[0]>;
const mount = (p: Props = {}) =>
  render(<RatingCard name="Ada" rating={null} closed={false} onRate={jest.fn(async () => {})} {...p} />);

describe("RatingCard", () => {
  it("asks with stars and Skip only; picking stars opens solved, note and Send", async () => {
    const onRate = jest.fn(async () => {});
    const onSkip = jest.fn();
    mount({ onRate, onSkip });
    expect(screen.queryByTestId("support-chat-rating-comment")).toBeNull();
    expect(screen.queryByTestId("support-chat-rate")).toBeNull();
    fireEvent.press(screen.getByText("Skip"));
    expect(onSkip).toHaveBeenCalledTimes(1);
    fireEvent.press(screen.getByLabelText("4 of 5 stars"));
    expect(screen.getByTestId("support-chat-rating-comment").props.maxLength).toBe(500);
    expect(screen.getByTestId("support-chat-rate").props.accessibilityState).toMatchObject({ disabled: true });
    fireEvent.press(screen.getByText("Yes"));
    expect(screen.getByTestId("support-chat-rate").props.accessibilityState).toMatchObject({ disabled: false });
    await act(async () => { fireEvent.press(screen.getByTestId("support-chat-rate")); });
    expect(onRate).toHaveBeenCalledWith(4, true, "");
  });

  it("has no Skip without onSkip", () => {
    mount();
    expect(screen.queryByTestId("support-chat-rating-skip")).toBeNull();
  });

  it("shows a saved rating as a short read-only thanks line", () => {
    mount({ rating: { stars: 3, solved: false, comment: "ok", created_at: 1 } });
    expect(screen.getByText("Thanks for your feedback")).toBeTruthy();
    expect(screen.getByText("Not solved")).toBeTruthy();
    expect(screen.queryByTestId("support-chat-rating-comment")).toBeNull();
    expect(screen.getByLabelText("3 of 5 stars").props.accessibilityRole).toBe("image");
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
  });

  it("shows nothing for an unrated conversation once the window has closed", () => {
    mount({ closed: true });
    expect(screen.toJSON()).toBeNull();
  });
});

describe("ConversationList", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useSupportChat } = require("./store") as typeof import("./store");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ConversationList } = require("./parts") as typeof import("./parts");
  afterEach(() => useSupportChat.getState().__reset());

  it("says there are no conversations yet", () => {
    const loadHistory = jest.fn(async () => {});
    useSupportChat.setState({ history: [], historyFailed: false, loadHistory });
    render(<ConversationList visible onClose={jest.fn()} />);
    expect(screen.getByText("No conversations yet")).toBeTruthy();
    expect(screen.getByText("Your chats with us show up here, so you can read them again later.")).toBeTruthy();
    expect(loadHistory).toHaveBeenCalled();
  });

  it("says a failed read failed, not 'No conversations yet', and Try again reads again", () => {
    const loadHistory = jest.fn(async () => {});
    useSupportChat.setState({ history: [], historyFailed: true, loadHistory });
    render(<ConversationList visible onClose={jest.fn()} />);
    expect(screen.getByText("We couldn't load your conversations")).toBeTruthy();
    expect(screen.queryByText("No conversations yet")).toBeNull();
    fireEvent.press(screen.getByTestId("support-history-error-retry"));
    expect(loadHistory).toHaveBeenCalledTimes(2);
  });
});
