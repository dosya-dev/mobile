import { render, screen, fireEvent, within } from "@testing-library/react-native";
import { SurveySheetView } from "./SurveySheet";
import type { ClientSurvey } from "./api";

const TWO: ClientSurvey = {
  id: "s1",
  questions: [
    { id: "q1", type: "score", prompt: "How likely are you to recommend dosya?" },
    { id: "q2", type: "choice", prompt: "What should we build next?", options: [{ id: "a", label: "Faster sync" }, { id: "b", label: "Photo search" }], allow_other: true },
  ],
};
const TEXT: ClientSurvey = { id: "s2", questions: [{ id: "q1", type: "text", prompt: "Anything to add?" }] };

function setup(survey: ClientSurvey) {
  const onAnswer = jest.fn(); const onSkip = jest.fn();
  render(<SurveySheetView survey={survey} onAnswer={onAnswer} onSkip={onSkip} />);
  return { onAnswer, onSkip };
}

it("Skip on the sheet calls skip with nothing answered", () => {
  const { onSkip, onAnswer } = setup(TWO);
  fireEvent.press(screen.getByText("Skip"));
  expect(onSkip).toHaveBeenCalledTimes(1);
  expect(onSkip).toHaveBeenCalledWith([]);
  expect(onAnswer).not.toHaveBeenCalled();
});

it("the close button skips too", () => {
  const { onSkip } = setup(TWO);
  fireEvent.press(screen.getByLabelText("Dismiss"));
  expect(onSkip).toHaveBeenCalledTimes(1);
  expect(onSkip).toHaveBeenCalledWith([]);
});

it("Next stays disabled until a score is picked, and answers go out together on the last question", () => {
  const { onAnswer } = setup(TWO);
  expect(screen.getByText("1 of 2")).toBeTruthy();
  fireEvent.press(screen.getByText("Next"));
  expect(screen.getByText("How likely are you to recommend dosya?")).toBeTruthy();
  fireEvent.press(screen.getByTestId("score-8"));
  fireEvent.press(screen.getByText("Next"));
  expect(screen.getByText("What should we build next?")).toBeTruthy();
  fireEvent.press(screen.getByText("Photo search"));
  fireEvent.press(screen.getByText("Send"));
  expect(onAnswer).toHaveBeenCalledTimes(1);
  expect(onAnswer).toHaveBeenCalledWith([{ question_id: "q1", score: 8 }, { question_id: "q2", choice: "b" }]);
});

it("skipping on question 2 keeps the answer to question 1", () => {
  const { onSkip } = setup(TWO);
  fireEvent.press(screen.getByTestId("score-3"));
  fireEvent.press(screen.getByText("Next"));
  fireEvent.press(screen.getByText("Skip"));
  expect(onSkip).toHaveBeenCalledTimes(1);
  expect(onSkip).toHaveBeenCalledWith([{ question_id: "q1", score: 3 }]);
});

it("Other opens a text box; an empty Other cannot be sent, a typed one is sent as text", () => {
  const { onAnswer } = setup({ id: "s3", questions: [TWO.questions[1]] });
  fireEvent.press(screen.getByText("Other"));
  fireEvent.press(screen.getByText("Send"));
  expect(onAnswer).not.toHaveBeenCalled();
  expect(screen.getByText("Please don't include personal details like passwords or card numbers.")).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText("Other"), "  dark mode  ");
  fireEvent.press(screen.getByText("Send"));
  expect(onAnswer).toHaveBeenCalledTimes(1);
  expect(onAnswer).toHaveBeenCalledWith([{ question_id: "q2", choice: "other", text: "dark mode" }]);
});

it("a text question trims and shows the personal-details hint", () => {
  const { onAnswer } = setup(TEXT);
  expect(screen.getByText("Please don't include personal details like passwords or card numbers.")).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText("Anything to add?"), "  hello ");
  fireEvent.press(screen.getByText("Send"));
  expect(onAnswer).toHaveBeenCalledTimes(1);
  expect(onAnswer).toHaveBeenCalledWith([{ question_id: "q1", text: "hello" }]);
});

it("score buttons sit in two rows (0-5, 6-10), each at least 44 pt tall, labels at the ends", () => {
  setup(TWO);
  const row0 = screen.getByTestId("score-row-0");
  const row1 = screen.getByTestId("score-row-1");
  for (let n = 0; n <= 5; n++) expect(within(row0).getByTestId(`score-${n}`)).toBeTruthy();
  for (let n = 6; n <= 10; n++) expect(within(row1).getByTestId(`score-${n}`)).toBeTruthy();
  for (let n = 0; n <= 10; n++) expect(screen.getByTestId(`score-${n}`).props.className).toContain("min-h-11");
  expect(screen.getByText("Not likely")).toBeTruthy();
  expect(screen.getByText("Very likely")).toBeTruthy();
});
