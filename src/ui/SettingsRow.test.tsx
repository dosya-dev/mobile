import { render, screen, fireEvent } from "@testing-library/react-native";
import { SettingsRow } from "./SettingsRow";

// Icons are lucide SVGs and carry `aria-hidden` unless given a label, which is
// correct for a decorative glyph. RNTL skips hidden elements by default, so
// these queries opt in explicitly - including the negative ones, which would
// otherwise pass because the element is hidden rather than because it is absent.
const HIDDEN = { includeHiddenElements: true } as const;

it("renders label and description and fires onPress", () => {
  const onPress = jest.fn();
  render(<SettingsRow testID="row" label="Favourites" description="Starred files" onPress={onPress} />);
  expect(screen.getByText("Favourites")).toBeTruthy();
  expect(screen.getByText("Starred files")).toBeTruthy();
  fireEvent.press(screen.getByTestId("row"));
  expect(onPress).toHaveBeenCalled();
});

it("shows a chevron when pressable with no right slot", () => {
  render(<SettingsRow testID="row" label="Trash" onPress={() => {}} />);
  expect(screen.getByTestId("row-chevron", HIDDEN)).toBeTruthy();
});

it("omits the chevron when a right slot is supplied", () => {
  render(<SettingsRow testID="row" label="Wi-Fi only" right={<></>} onPress={() => {}} />);
  expect(screen.queryByTestId("row-chevron", HIDDEN)).toBeNull();
});

it("shows a value label without losing the chevron", () => {
  render(<SettingsRow testID="row" label="Appearance" value="System" onPress={() => {}} />);
  expect(screen.getByText("System")).toBeTruthy();
  expect(screen.getByTestId("row-chevron", HIDDEN)).toBeTruthy();
});

describe("toggle rows (one switch for assistive tech)", () => {
  it("is a single switch element named by the label, with the checked state and the description as hint", () => {
    render(<SettingsRow testID="row" label="Photos" description="Back up photos" toggle={{ value: true, onValueChange: () => {}, testID: "sw" }} />);
    const row = screen.getByTestId("row");
    expect(row.props.accessibilityRole).toBe("switch");
    expect(row.props.accessibilityLabel).toBe("Photos");
    expect(row.props.accessibilityHint).toBe("Back up photos");
    expect(row.props.accessibilityState).toEqual(expect.objectContaining({ checked: true, disabled: false }));
    expect(screen.getByRole("switch", { name: "Photos" })).toBeTruthy();
  });

  it("hides the inner Switch from assistive tech so it is not read as a second, nameless switch", () => {
    render(<SettingsRow label="Photos" toggle={{ value: false, onValueChange: () => {}, testID: "sw" }} />);
    const sw = screen.getByTestId("sw");
    expect(sw.props.accessible).toBe(false);
    expect(sw.props.importantForAccessibility).toBe("no");
  });

  it("flips the value when the row itself is pressed", () => {
    const onValueChange = jest.fn();
    render(<SettingsRow testID="row" label="Photos" toggle={{ value: false, onValueChange }} />);
    fireEvent.press(screen.getByTestId("row"));
    expect(onValueChange).toHaveBeenCalledWith(true);
  });

  it("still takes a change from the Switch itself", () => {
    const onValueChange = jest.fn();
    render(<SettingsRow label="Photos" toggle={{ value: true, onValueChange, testID: "sw" }} />);
    fireEvent(screen.getByTestId("sw"), "valueChange", false);
    expect(onValueChange).toHaveBeenCalledWith(false);
  });

  it("reports disabled and ignores presses when disabled", () => {
    const onValueChange = jest.fn();
    render(<SettingsRow testID="row" label="Photos" toggle={{ value: false, onValueChange, disabled: true }} />);
    expect(screen.getByTestId("row").props.accessibilityState).toEqual(expect.objectContaining({ checked: false, disabled: true }));
    fireEvent.press(screen.getByTestId("row"));
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("shows no chevron on a toggle row", () => {
    render(<SettingsRow testID="row" label="Photos" toggle={{ value: false, onValueChange: () => {} }} />);
    expect(screen.queryByTestId("row-chevron", HIDDEN)).toBeNull();
  });
});
